export const FRIENDLY_SERVER_ERROR = "Something went wrong on our side. Please try again.";

export function apiError(response: Response, error: unknown, fallback: string): string {
  if (response.status >= 500 || error === "Internal error" || typeof error !== "string") {
    return FRIENDLY_SERVER_ERROR;
  }
  return error || fallback;
}

export function friendlyError(error: unknown, fallback: string): string {
  if (error instanceof SyntaxError || (error instanceof Error && error.message === "Internal error")) {
    return FRIENDLY_SERVER_ERROR;
  }
  if (error instanceof Error && error.message === "Failed to fetch") return FRIENDLY_SERVER_ERROR;
  return error instanceof Error ? error.message : fallback;
}
