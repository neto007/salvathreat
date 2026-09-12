# SalvaThreat

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE.md)

**SalvaThreat** is an open-source web application for team-based threat modeling. Organizations run structured sessions by inviting developers, DevOps, architects, and security engineers to map systems, record threats and mitigations, and review risk in one place—instead of scattering notes across documents and slides.

The project is **Apache 2.0** licensed. The [application source](salvathreat-app/) ships as a modern stack (Bun, Hono, Prisma, PostgreSQL, React) and is designed to be **self-hosted** so data stays under your control.

---

## Mission

Bridge the gap between security frameworks and real architectures: make it easy to **draw** data flows, **attach** threats and mitigations from recognized knowledge bases, **collaborate** with clear ownership and history, and **review** how risk changes over time.

![SalvaThreat](/assets/images/salvathreat.png)

---

## What SalvaThreat offers

- **Data Flow Diagrams (DFDs)** — Interactive diagrams for processes, data stores, external entities, flows, and trust boundaries, with **Draw.io / .drawio import** and diagram templates for fast onboarding.
- **AI-assisted diagram creation & analysis** — Describe an architecture, paste IaC/cloud JSON, or share an image; the AI proposes a diagram (elements, data flows, protocols, encryption, trust boundaries, real vendor icons for AWS/Azure/GCP) and a full threat/mitigation analysis, with nothing written until you approve it.
- **Component Library** — Drag pre-built security components into diagrams and use the Component Threat Library to browse, edit, and revert predefined threat/mitigation mappings per framework.
- **Threats, mitigations, and risk** — Link mitigations to threats; record likelihood, impact, and risk score; see risk-oriented views in **analytics** and heatmap overlays.
- **Knowledge base** — Browse and apply content from multiple frameworks (STRIDE, PASTA, LINDDUN, OWASP references, MITRE-oriented material, CVSS-oriented guidance—see the app and docs for the current catalog).
- **Collaboration** — Products shared with teammates; **RBAC**, invitations, live cursor tracking, real-time diagram sync, auto-save, and visibility controls aligned with how teams actually work.
- **Approvals and risk acceptance** — Formal approval workflows, justification tracking, a dedicated approvals dashboard, and notifications for reviewers and collaborators.
- **Notifications and search** — In-app bell with unread badges plus global search (⌘K / Ctrl+K) for products, diagrams, KB threats, and mitigations.
- **DevOps integration** — API Tokens for machine access, a scriptable pipeline (`scripts/threat_model_pipeline.py`) to build and analyze a diagram end-to-end from CI, JIRA issue creation from threat cards, a generic vulnerability-findings export for ASPM/vulnerability-management platforms, and a CI/CD Security Gate endpoint for pass/fail checks.
- **History** — **Diagram versioning** with comparison, including visibility into threat and mitigation changes—not only canvas edits.
- **Comments** — Discussion on threats and mitigations for async review.
- **Custom frameworks** — Define organization-specific methodology and reuse it across diagrams.

---

## Why SalvaThreat?

- **Open source and self-hosted** — Inspect the code, adapt it, and run it in your environment.
- **Many frameworks, one workspace** — Combine diagramming, a structured threat/mitigation model, and a growing knowledge base instead of maintaining separate spreadsheets and diagrams.
- **Built as a product, not a static site** — Authentication, teams, persistence, and UI workflows for day-to-day threat modeling—not only reference pages.
- **Extensible methodology** — Custom frameworks sit alongside built-in catalogs so teams can encode their own standards.
- **Practical outputs** — Analytics, versioning, and structured data (e.g. diagram export) support reviews, onboarding, and continuous refinement of a threat model.

---

## Repository layout

- **[SalvaThreat application (`salvathreat-app/`)](salvathreat-app/)** — Backend, frontend, Docker Compose, tool documentation, and automation scripts (`salvathreat-app/scripts/`).

---

## Documentation

### Installation & setup

Run SalvaThreat locally or in your infrastructure:

👉 **[Installation guide](salvathreat-app/docs/installation.md)**

### Development & contributing

Build, test, and submit changes:

👉 **[Development guide](salvathreat-app/docs/development.md)**

### User guide

Learn the main UI flows (products, diagrams, threats, mitigations, settings):

👉 **[User guide](salvathreat-app/docs/user-guide.md)**

### Releases

What changed in each version:

👉 **[Changelog](CHANGELOG.md)**

---

## License

- The **software** is licensed under the [Apache License 2.0](LICENSE.md).
- The **documentation and content** are licensed under [Creative Commons Attribution-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-sa/4.0/).
