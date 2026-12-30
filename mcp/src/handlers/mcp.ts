import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { SERVER_NAME } from '../index';

/** Placeholder until the Streamable HTTP adapter lands. */
export const handler = (): Promise<APIGatewayProxyStructuredResultV2> =>
  Promise.resolve({
    statusCode: 501,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ error: `${SERVER_NAME} is not implemented` }),
  });
