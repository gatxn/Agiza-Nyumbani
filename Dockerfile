FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

ENV HOST=0.0.0.0
# Same default as server/config.py and .do/app.yaml (http_port 5500). Hosts
# that inject their own PORT variable override this at run time.
ENV PORT=5500

EXPOSE 5500

CMD ["python", "-m", "server.main"]
