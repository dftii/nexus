/** State of the create form (`useActionState`). */
export type CreateCaseState =
  | { status: "idle" }
  | { status: "ok"; caseId: string; requestId: string }
  | { status: "error"; message: string; fieldErrors: Record<string, string> };

/** State of the resolve and correction forms. */
export type ActionState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; message: string; fieldErrors?: Record<string, string> };

export const initialCreateCaseState: CreateCaseState = { status: "idle" };
export const initialActionState: ActionState = { status: "idle" };
