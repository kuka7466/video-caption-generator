.PHONY: dev build start stop test lint clean setup dev-frontend dev-backend dev-docker test-backend typecheck

dev:
	./scripts/start.sh

dev-frontend:
	cd frontend && DATABASE_URL="file:./data/captions.db" npm run dev

dev-backend:
	cd backend && .venv/bin/python app.py

build:
	docker compose build

start:
	docker compose up -d

stop:
	docker compose down

logs:
	docker compose logs -f

dev-docker:
	docker compose -f docker-compose.dev.yml up --build

test: test-backend

test-backend:
	cd backend && PYTHONPATH=. .venv/bin/python -m pytest tests/ -v

lint:
	cd frontend && npm run lint

typecheck:
	cd frontend && npm run build

setup:
	cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
	cd frontend && npm install && DATABASE_URL="file:./data/captions.db" npx prisma generate && DATABASE_URL="file:./data/captions.db" npx prisma db push

clean:
	rm -rf backend/data/temp/* backend/__pycache__ frontend/.next
