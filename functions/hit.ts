// POST /hit: one page view or link click from js/hits.js, added to today's totals (see _hits.ts).
import { recordClick } from "./_hits";

interface Env { STATS?: D1Database }

export const onRequestPost: PagesFunction<Env> = ({ request, env }) => recordClick(request, env.STATS, "janerek.com");
