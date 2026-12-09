FROM clamav/clamav:1.4 AS signature-seed
FROM python:3.14-slim-trixie AS parser-base

RUN apt-get update \
    && apt-get install -y --no-install-recommends clamav clamav-freshclam \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --chmod=644 tools/evidence-extractor/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir --require-hashes -r requirements.txt
COPY --chmod=644 tools/evidence-extractor/extract_evidence.py tools/evidence-extractor/serve.py ./

CMD ["python", "serve.py"]

FROM parser-base AS release
# Seed with official data so FreshClam can apply incremental updates.
COPY --from=signature-seed --chown=clamav:clamav /var/lib/clamav/ /var/lib/clamav/
RUN freshclam --stdout \
    && clamscan --official-db-only=yes --fail-if-cvd-older-than=2 /etc/os-release \
    && chmod -R a+rX /var/lib/clamav

USER 65532:65532
