import { createFileRoute } from "@tanstack/react-router";
import { NotFound } from "@/components/not-found";

// Prerendered to 404.html, which the static host serves, with status 404,
// for any path that has no file.
export const Route = createFileRoute("/404")({ component: NotFound });
