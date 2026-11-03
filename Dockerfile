FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV ATLAS_DATA_DIR=/data PORT=8000
RUN useradd -m atlas && mkdir -p /data && chown -R atlas:atlas /data /app
USER atlas
EXPOSE 8000
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:${PORT:-8000} --workers 1 --threads 4 --timeout 180 app:app"]
