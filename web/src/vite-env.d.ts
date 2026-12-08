/// <reference types="vite/client" />

// Side-effect-only CSS packages that ship no type declarations.
declare module '@fontsource-variable/inter'

// Stamped by vite.config.ts from git at build time (build-version.ts).
declare const __TOTEM_VERSION__: { version: string; date: string; commit: string }

// A page's stylesheets without its code (page-css.ts; App.tsx).
declare module '*?page-css'
