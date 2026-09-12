# SalvaThreat Development & Contributing Guide

Welcome! This guide is for developers looking to contribute to the SalvaThreat codebase or set up a localized development environment.

---

## 🛠 Tech Stack

- **Frontend**: React + TypeScript, shadcn/ui, ReactFlow
- **Backend**: Bun + Hono + Prisma (TypeScript)
- **Database**: PostgreSQL 16
- **Package Managers**: `pnpm` (frontend), `bun` (backend)

---

## 💻 Local Development Setup

If you want to contribute to the code, follow these steps to run the services locally.

### 1. Prerequisites
- **Node.js** (v18+) & **pnpm**
- **Bun** (v1.3+)
- **Docker** (for running the database locally)

### 2. General Setup
```bash
git clone https://github.com/neto007/salvathreat.git
cd salvathreat/salvathreat-app
cp .env.example .env
```

### 3. Start the Database
```bash
docker compose up -d postgres
```

### 4. Backend Setup (Bun)
```bash
cd backend-bun
bun install
bun run prisma:migrate
bun run dev
```
The API will be available at [http://localhost:8000](http://localhost:8000).

### 5. Frontend Setup (React)
```bash
cd ../frontend
pnpm install
pnpm dev
```
The UI will be available at [http://localhost:5173](http://localhost:5173).

---

## 🚀 Pull Request Process

1. **Fork** the repository and create your branch from `main`.
2. **Format and Lint**:
   - Backend: `bun run lint`
   - Frontend: `pnpm lint`
3. **Tests**: Ensure tests pass via `bun test` or `pnpm test`.
4. **Sign-off**: Contributions are licensed under [Apache 2.0](LICENSE.md).

---

## 🏗 Project Structure

```text
salvathreat-app/
├── frontend/           # React + TypeScript
├── backend-bun/        # Bun + Hono + Prisma
└── docs/               # Documentation files
```

---

## 💬 Community & Support

- **Reporting Issues**: Use GitHub Issues for bugs or feature requests.
