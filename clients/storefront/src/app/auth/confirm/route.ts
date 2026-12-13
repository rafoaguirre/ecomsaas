import { NextResponse } from 'next/server';
import { emailAuth } from '@/lib/email-auth';
export async function GET(request: Request) {
  const destination = await (await emailAuth()).exchange(request, 'recovery');
  return NextResponse.redirect(destination, {
    status: 303,
    headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
