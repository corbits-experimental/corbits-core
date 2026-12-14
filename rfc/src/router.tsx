import {
  createRouter as createTanStackRouter,
  lazyRouteComponent,
} from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

function createRouter() {
  return createTanStackRouter({
    routeTree,
    defaultPreload: "intent",
    scrollRestoration: true,
    defaultNotFoundComponent: lazyRouteComponent(
      () => import("@/components/not-found"),
      "NotFound",
    ),
  });
}

// TanStack Start imports getRouter; its inferred type registers the routes.
export function getRouter(): ReturnType<typeof createRouter> {
  return createRouter();
}
