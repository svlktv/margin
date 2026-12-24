FROM python:3.12-slim-bookworm
WORKDIR /app
RUN pip install --no-cache-dir flask==3.1.3 gunicorn==23.0.0 argon2-cffi==25.1.0 cryptography==46.0.7
COPY . .
ENV PYTHONDONTWRITEBYTECODE=1
CMD ["gunicorn","--bind=0.0.0.0:8080","--threads=6","--timeout=90","portal:app"]
RUN mkdir /data /status && chown 10001:10001 /data
