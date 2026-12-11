export PYTHONPATH := contracts/python:services/quant:services/data:services/api
setup:
	python -m pip install -r requirements.txt
fixtures:
	python scripts/make_fixtures.py
api:
	LATTICE_FIXTURES=$${LATTICE_FIXTURES:-1} uvicorn app.main:app --app-dir services/api --reload --port 8000
web:
	cd apps/web && pnpm dev
test:
	pytest -q services
	cd apps/web && pnpm test --if-present
lint:
	ruff check services contracts scripts
