FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV ATLAS_DATA_DIR=/data PORT=8000
RUN useradd -m atlas && mkdir -p /data && chown -R atlas:atlas /data /app
EXPOSE 8000
CMD ["python", "deploy_start.py"]
