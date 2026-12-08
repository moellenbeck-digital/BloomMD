# Lean embedding service for BGE-M3 int8/ONNX (#692): onnxruntime (CPU provider) + tokenizers behind POST /v1/embeddings.
# Build:  docker build -t bloommd-embedding deploy/local/embedding   (add --platform linux/amd64 for the cluster)
# The model is NOT in the image; mount the prepared directory read-only at /models/bge-m3-int8 (deploy/local/embedding/README.md).
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64

# The container sees every CPU of the node; the thread pools follow the CPU limit instead (#692).
# MALLOC_ARENA_MAX: fewer glibc malloc arenas, so the idle memory stays near the level after loading.
# ORT_DISABLE_TELEMETRY: onnxruntime 1.32 otherwise sends usage telemetry to Microsoft (#692); server.py sets it as well.
ENV PYTHONDONTWRITEBYTECODE=1 \
    ORT_DISABLE_TELEMETRY=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OMP_NUM_THREADS=2 \
    EMBEDDING_THREADS=2 \
    MALLOC_ARENA_MAX=2

WORKDIR /app
COPY --chmod=0444 requirements.txt /app/requirements.txt
# requirements.txt pins every package with sha256 hashes (from requirements.in); wheels only, no source builds.
RUN pip install --no-compile --require-hashes --only-binary=:all: -r /app/requirements.txt \
 && useradd --system --uid 10001 --no-create-home embedding
COPY --chmod=0444 server.py /app/server.py

USER 10001
EXPOSE 7997
ENTRYPOINT ["python", "/app/server.py"]
