import { Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

@Injectable()
export class Database implements OnModuleDestroy {
  readonly pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is required.');
    const ca = process.env.DATABASE_CA_CERT;
    const url = new URL(connectionString);
    // pg replaces the entire TLS configuration when sslmode is in the URL.
    if (ca) {
      for (const key of ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey']) {
        url.searchParams.delete(key);
      }
    }
    this.pool = new Pool({
      connectionString: ca ? url.href : connectionString,
      ssl: ca ? { ca, rejectUnauthorized: true } : undefined,
      max: 4,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
      idle_in_transaction_session_timeout: 5000,
    });
    this.pool.on('error', () => console.error('Idle database connection failed.'));
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async ready() {
    try {
      await this.pool.query('SELECT 1 FROM yamu.trips t LEFT JOIN yamu.trip_locations l ON l.trip_id = t.id LIMIT 1');
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : 'unknown';
      console.error('Booking database readiness failed', code);
      throw new ServiceUnavailableException('Booking database is unavailable.');
    }
    return { status: 'ready' };
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
