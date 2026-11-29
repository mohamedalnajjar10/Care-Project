import { Global, Module } from '@nestjs/common';
import { CareSearchIndexer } from './indexes/care-search.indexer';
import { CareSearchService } from './indexes/care-search.service';
import { MeiliClientProvider } from './meili/meili.client';
import { MeiliService } from './meili/meili.service';

@Global()
@Module({
  providers: [
    MeiliClientProvider,
    MeiliService,
    CareSearchService,
    CareSearchIndexer,
  ],
  exports: [MeiliService, CareSearchService, CareSearchIndexer],
})
export class SearchModule {}
