import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const app = createApp();

describe('routes internes de sauvegarde', () => {
  it('refuse un export PostgreSQL sans jeton OIDC', async () => {
    const response = await request(app).post('/api/v1/internal/backups/export');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHORIZED');
  });

  it('refuse un jeton mal formé sans appeler pg_dump', async () => {
    const response = await request(app)
      .post('/api/v1/internal/backups/export')
      .set('Authorization', 'Bearer not-a-jwt');
    expect(response.status).toBe(401);
  });

  it('refuse le déchiffrement sans jeton OIDC', async () => {
    const response = await request(app)
      .post('/api/v1/internal/backups/decrypt')
      .set('Content-Type', 'application/gzip')
      .send('not-an-archive');
    expect(response.status).toBe(401);
  });
});
