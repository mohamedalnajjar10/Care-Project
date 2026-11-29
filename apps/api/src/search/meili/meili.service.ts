import { Inject, Injectable } from '@nestjs/common';
import { MeilisearchApiError, type Index, type Meilisearch } from 'meilisearch';
import { ConfigService } from '@nestjs/config';
import { MEILI_CLIENT } from './meili.constants';

@Injectable()
export class MeiliService {
  constructor(
    @Inject(MEILI_CLIENT) public readonly client: Meilisearch,
    private readonly config: ConfigService,
  ) {}

  async ensureIndex(): Promise<void> {
    const index = this.getIndex();
    try {
      await this.client.getIndex(index.uid);
    } catch (error) {
      if (
        !(error instanceof MeilisearchApiError) ||
        error.cause?.code !== 'index_not_found'
      ) {
        throw error;
      }

      const task = await this.client.createIndex(index.uid, {
        primaryKey: 'id',
      });
      await this.waitForTask(task.taskUid, 'index_already_exists');
    }
  }

  async waitForTask(taskUid: number, acceptableError?: string): Promise<void> {
    const task = await this.client.tasks.waitForTask(taskUid, {
      timeout: 30_000,
    });

    if (
      task.status !== 'succeeded' &&
      (!acceptableError || task.error?.code !== acceptableError)
    ) {
      throw new Error(
        `Meilisearch task ${taskUid} ${task.status}: ${task.error?.message ?? 'no error details'}`,
      );
    }
  }

  getIndex(indexName?: string): Index {
    const name =
      indexName ?? this.config.get<string>('MEILI_SEARCH_INDEX', 'care_search');
    return this.client.index(name);
  }
}
