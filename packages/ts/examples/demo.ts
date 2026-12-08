import { AqsClient, AqsApiError } from '../src/index.js';

async function main() {
  // Initialize client with token
  const client = new AqsClient({
    token: process.env.AQS_TOKEN || 'demo_token_123',
    baseUrl: 'https://api.aqscloud.online',
  });

  console.log('Initializing AQS Client...');

  try {
    // 1. Fetch System Health
    const health = await client.system.getHealth();
    console.log('System Health:', health.data);

    // 2. List Projects
    const projects = await client.projects.list();
    console.log('Projects Count:', projects.data.total);

    // 3. Create a Container Deployment
    if (projects.data.items.length > 0) {
      const projId = projects.data.items[0].id;
      const newContainer = await client.projects.containers.create({
        projectId: projId,
        name: 'web-api-node',
        image: 'node:18-alpine',
        ports: [{ container: 3000, protocol: 'http' }],
        environment: [{ key: 'NODE_ENV', value: 'production' }],
      });
      console.log('Deployed Container:', newContainer.data);
    }
  } catch (error) {
    if (error instanceof AqsApiError) {
      console.error(`API Error [HTTP ${error.statusCode}]:`, error.message);
    } else {
      console.error('Unexpected Error:', error);
    }
  }
}

main();
