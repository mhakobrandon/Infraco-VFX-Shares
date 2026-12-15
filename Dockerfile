# InfraCo VFEX Share Price System - dashboard + API + scheduler in one container.
#   docker compose up -d --build      (see docker-compose.yml and README "Docker")
FROM python:3.13-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    TZ=Africa/Harare \
    MPLCONFIGDIR=/tmp/matplotlib \
    VFEX_HOST=0.0.0.0 \
    VFEX_PORT=8050

WORKDIR /app

# Dependencies first, so code changes do not reinstall them.
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .

# Seed history kept outside data/ (which is a volume), the entrypoint loads it into an empty database.
# sed: tolerate Windows line endings in the shell script. Non-root user for the running service.
RUN mkdir -p seed config data output logs \
 && cp data/seed_infraco.csv seed/ \
 && sed -i 's/\r$//' docker/entrypoint.sh \
 && useradd --uid 1000 --create-home app \
 && chown -R app:app /app

USER app
EXPOSE 8050

HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8050/api/health', timeout=4).status == 200 else 1)"

ENTRYPOINT ["sh", "/app/docker/entrypoint.sh"]
CMD ["python", "web_server.py"]
