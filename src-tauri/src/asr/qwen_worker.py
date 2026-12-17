import contextlib
import gc
import json
import os
import sys
import traceback

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

_protocol = sys.stdout.buffer
_model = None
_torch = None
_actual_backend = None


def _send(request_id, ok, result=None, error=None):
    response = {"id": request_id, "ok": ok}
    if result is not None:
        response["result"] = result
    if error is not None:
        response["error"] = error
    _protocol.write((json.dumps(response, ensure_ascii=False) + "\n").encode("utf-8"))
    _protocol.flush()


def _read_exact(byte_count):
    chunks = bytearray()
    while len(chunks) < byte_count:
        chunk = sys.stdin.buffer.read(byte_count - len(chunks))
        if not chunk:
            raise EOFError("Audio payload ended before the declared byte count.")
        chunks.extend(chunk)
    return bytes(chunks)


def _load_model(request):
    global _model, _torch, _actual_backend
    import torch
    from qwen_asr import Qwen3ASRModel

    torch.set_num_threads(min(8, os.cpu_count() or 1))
    requested = request.get("backend", "auto")
    cuda_available = torch.cuda.is_available()
    if requested == "cuda" and not cuda_available:
        raise RuntimeError("CUDA was requested, but the Qwen PyTorch runtime cannot access CUDA.")
    use_cuda = requested == "cuda" or (requested == "auto" and cuda_available)
    if requested not in ("auto", "cuda", "cpu"):
        raise ValueError("Unsupported compute backend.")

    def create_model(cuda):
        device = "cuda:0" if cuda else "cpu"
        dtype = torch.float16 if cuda else torch.float32
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        with contextlib.redirect_stdout(sys.stderr):
            return Qwen3ASRModel.from_pretrained(
                request["model_path"],
                device_map=device,
                dtype=dtype,
                max_inference_batch_size=1,
                max_new_tokens=512,
            )

    if use_cuda:
        try:
            _model = create_model(True)
        except Exception:
            _model = None
            gc.collect()
            torch.cuda.empty_cache()
            if requested == "cuda":
                raise
            _model = create_model(False)
            _actual_backend = "cpu"
            _torch = torch
            return {
                "backend": _actual_backend,
                "detail": "Qwen CUDA initialization failed; loaded on CPU instead.",
            }
    else:
        _model = create_model(False)

    _torch = torch
    _actual_backend = "cuda" if use_cuda else "cpu"
    return {
        "backend": _actual_backend,
        "detail": "Qwen3-ASR loaded on " + _actual_backend.upper() + ".",
    }


def _handle(request):
    global _model, _torch, _actual_backend
    command = request.get("command")

    if command == "ping":
        return {"ready": True}

    if command == "download_model":
        from huggingface_hub import snapshot_download

        with contextlib.redirect_stdout(sys.stderr):
            path = snapshot_download(
                repo_id=request["repo_id"],
                revision=request["revision"],
                local_dir=request["model_path"],
            )
        return {"model_path": path}

    if command == "load_model":
        if _model is not None:
            raise RuntimeError("Unload the current Qwen model before loading another.")
        return _load_model(request)

    if command == "unload_model":
        _model = None
        _actual_backend = None
        gc.collect()
        if _torch is not None and _torch.cuda.is_available():
            _torch.cuda.empty_cache()
        _torch = None
        return {"unloaded": True}

    if command == "transcribe":
        if _model is None:
            raise RuntimeError("Qwen model is not loaded.")
        import numpy as np

        sample_count = request.get("sample_count")
        payload_bytes = request.get("payload_bytes")
        if (
            not isinstance(sample_count, int)
            or sample_count <= 0
            or not isinstance(payload_bytes, int)
            or payload_bytes != sample_count * 2
            or payload_bytes > 64 * 1024 * 1024
        ):
            raise ValueError("Invalid PCM payload size.")
        pcm = np.frombuffer(_read_exact(payload_bytes), dtype="<i2")
        audio = pcm.astype(np.float32) / 32768.0
        with contextlib.redirect_stdout(sys.stderr):
            result = _model.transcribe(
                audio=(audio, 16000),
                language=None,
                return_time_stamps=False,
            )[0]
        return {
            "text": result.text.strip(),
            "language": result.language,
        }

    if command == "shutdown":
        return {"shutdown": True}

    raise ValueError("Unknown worker command.")


def main():
    for line in sys.stdin.buffer:
        try:
            request = json.loads(line.decode("utf-8"))
            request_id = request.get("id")
            try:
                result = _handle(request)
                _send(request_id, True, result=result)
                if request.get("command") == "shutdown":
                    return
            except Exception as error:
                _send(request_id, False, error=str(error))
                traceback.print_exc(file=sys.stderr)
        except Exception as error:
            _send(None, False, error=str(error))


if __name__ == "__main__":
    main()
