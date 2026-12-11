import { NextResponse } from 'next/server';
import { nodeRole, replacedInfo } from './nodes';

/**
 * A node takes its keys from its main server, and the next key list from the
 * main undoes anything changed here. So on a node every route that creates,
 * changes or removes a key refuses, with a reason the page can show. The same
 * holds on a main that was replaced: it sends nothing, so a key changed there
 * would exist on that one server only.
 * Returns null on a main or on an only server.
 */
export function refuseOnNode(): NextResponse | null {
  if (nodeRole()) {
    return NextResponse.json(
      { error: 'This server is a node: keys are managed on the main server.', code: 'node-locked' },
      { status: 409 },
    );
  }
  if (replacedInfo()) {
    return NextResponse.json(
      { error: 'Another server took over as main: keys are locked here until this server takes back or joins the new main.', code: 'node-locked' },
      { status: 409 },
    );
  }
  return null;
}
