FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/contracts/python:/app/services/quant:/app/services/data:/app/services/api \
    LATTICE_FIXTURES=0 \
    CORS_ORIGINS=""

COPY requirements.txt ./
COPY services/quant/requirements.txt services/quant/requirements.txt
COPY services/data/requirements.txt services/data/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY contracts/python contracts/python
COPY contracts/fixtures contracts/fixtures
COPY services/quant/lattice_quant services/quant/lattice_quant
COPY services/data/lattice_data services/data/lattice_data
COPY services/data/fixtures services/data/fixtures
COPY services/api/app services/api/app
COPY services/api/actions.json services/api/actions.json

RUN mkdir /app/data && chown 10001:10001 /app/data
USER 10001:10001
EXPOSE 8080
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
