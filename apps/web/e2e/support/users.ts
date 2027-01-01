// Dos usuarios PENDING para que los flujos 1 y 5 no dependan del orden.
export const PENDING_GUARD = {
  id: "e2e-pendiente-guard",
  name: "E2E Pendiente Guard",
  email: "e2e-pendiente-guard@example.test",
} as const;

export const PENDING_APPROVE = {
  id: "e2e-pendiente-aprobar",
  name: "E2E Pendiente Aprobar",
  email: "e2e-pendiente-aprobar@example.test",
} as const;

// Lo crea el seed con DEV_TESTER_PASSWORD (src/lib/dev-login.ts): aprobado y no administrador.
export const TESTER = {
  email: "tester@dev.local",
} as const;

// El admin del seed (src/lib/dev-login.ts), para firmar su sesión sin pasar por el Dev Login.
export const DEV_ADMIN = {
  id: "dev-local-user-001",
  name: "Dev Admin",
  email: "admin@dev.local",
} as const;
