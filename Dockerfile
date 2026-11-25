FROM python:3.12-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1
# Local time is America/New_York: the exports bucket agent usage by local day (SQLite 'localtime')
# and stamp the snapshot with local time, as they do on the host.
ENV TZ=America/New_York
# The API binds all interfaces by default; compose runs with host networking and passes
# CONSTELLATION_API_HOST through (127.0.0.1 for loopback only).
# 8765 is the pages' established origin (see docker-compose.yml).
ENV CONSTELLATION_API_HOST=0.0.0.0
ENV CONSTELLATION_API_PORT=8765

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY . /app

EXPOSE 8765

ENTRYPOINT ["python", "-m", "api"]
