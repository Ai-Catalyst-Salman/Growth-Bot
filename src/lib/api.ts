import "server-only";
import { getAdmin } from "@/lib/auth";
import { createAdminRoute } from "./api-core.ts";

export { json } from "./api-core.ts";

/** Wrap an admin-only route handler: same-origin check → session + public.admins → safe error mapping. */
export const adminRoute = createAdminRoute(getAdmin);
