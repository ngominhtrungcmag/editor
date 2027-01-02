# Contributing to Orbital Studio

Thank you for your interest in contributing to **Orbital Studio**! We welcome bug reports, feature proposals, UI/UX improvements, documentation updates, new motion blocks, and code contributions.

## Local Development Setup
Prerequisites: **Node.js 20+** and **npm**.

```bash
git clone https://github.com/ngominhtrungcmag/editor
cd editor
npm install
cp apps/web/.env.example apps/web/.env
npm run dev
```

## Pull Request Checklist
Before opening a pull request, please run:
```bash
npm run check
npm run lint
npm run test
```
- Keep PRs focused on a single concern and link the related issue (e.g., `Closes #123`).
- Include screenshots or a short recording for UI/UX changes.
- By participating in this project, you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md).
