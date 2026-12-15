import type { APIRoute } from 'astro';

export const prerender = false;

export const GET: APIRoute = ({ url }) => {
  return Response.json(
    { value: url.searchParams.get('value') },
    { headers: { 'Cache-Control': 'no-store' } },
  );
};
