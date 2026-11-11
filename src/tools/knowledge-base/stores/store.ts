import { defineStore } from "pinia";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  createKnowledgeLibrary,
  applyKnowledgeLibraryConfig,
  deleteKnowledgeDocument,
  deleteKnowledgeLibrary,
  getKnowledgeIndexStatus,
  ingestKnowledgeDocument,
  listKnowledgeChunks,
  listKnowledgeDocuments,
  listKnowledgeLibraries,
  rebuildKnowledgeLibrary,
  searchKnowledgeDetailed,
  updateKnowledgeDocumentTags,
  updateKnowledgeLibrary,
} from "../services/service";
import { processKnowledgeImportQueue } from "../services/ingestQueue";
import type {
  KnowledgeDocument,
  KnowledgeChunk,
  KnowledgeImportFailure,
  KnowledgeIndexStatus,
  KnowledgeLibrary,
  KnowledgeLibraryIndexConfig,
  KnowledgeLibraryUpdate,
  KnowledgeResult,
  KnowledgeSearchTrace,
  KnowledgeSearchStrategy,
} from "../../../shared/knowledge/types";

const errorHandler = createModuleErrorHandler("knowledge-base/store");

export const useKnowledgeStore = defineStore("knowledge-base", {
  state: () => ({
    libraries: [] as KnowledgeLibrary[],
    documents: [] as KnowledgeDocument[],
    chunks: [] as KnowledgeChunk[],
    results: [] as KnowledgeResult[],
    searchTraces: [] as KnowledgeSearchTrace[],
    activeLibraryId: null as string | null,
    selectedDocumentId: null as string | null,
    selectedResultId: null as string | null,
    indexStatus: null as KnowledgeIndexStatus | null,
    loading: false,
    documentsLoading: false,
    chunksLoading: false,
    importing: false,
    importProcessed: 0,
    importTotal: 0,
    searching: false,
    initializationError: null as unknown,
  }),

  getters: {
    activeLibrary(state): KnowledgeLibrary | null {
      return (
        state.libraries.find((item) => item.id === state.activeLibraryId) ||
        null
      );
    },
    selectedDocument(state): KnowledgeDocument | null {
      return (
        state.documents.find((item) => item.id === state.selectedDocumentId) ||
        null
      );
    },
    selectedResult(state): KnowledgeResult | null {
      return (
        state.results.find((item) => item.chunkId === state.selectedResultId) ||
        null
      );
    },
  },

  actions: {
    async initialize() {
      this.loading = true;
      this.initializationError = null;
      try {
        await this.refreshLibraries();
        const libraryIds = this.libraries.map((library) => library.id);
        void Promise.all(
          libraryIds.map((libraryId) =>
            processKnowledgeImportQueue(libraryId, [])
          )
        )
          .then(() => this.refreshLibraries())
          .catch((error) => {
            errorHandler.error(error, "恢复知识资料摄取任务失败");
          });
      } catch (error) {
        this.initializationError = error;
        errorHandler.error(error, "初始化知识资料库失败");
      } finally {
        this.loading = false;
      }
    },

    async refreshLibraries(preferredId?: string) {
      const previousId = this.activeLibraryId;
      this.libraries = await listKnowledgeLibraries();
      const nextId = preferredId || this.activeLibraryId;
      this.activeLibraryId = this.libraries.some((item) => item.id === nextId)
        ? nextId
        : this.libraries[0]?.id || null;
      if (previousId !== this.activeLibraryId) {
        this.results = [];
        this.searchTraces = [];
        this.selectedResultId = null;
        this.selectedDocumentId = null;
        this.chunks = [];
        this.indexStatus = null;
      }
      await this.refreshDocuments();
    },

    async selectLibrary(libraryId: string) {
      if (libraryId === this.activeLibraryId) return;
      this.activeLibraryId = libraryId;
      this.results = [];
      this.selectedResultId = null;
      this.selectedDocumentId = null;
      this.chunks = [];
      this.indexStatus = null;
      await this.refreshDocuments();
    },

    async refreshDocuments() {
      this.documentsLoading = true;
      try {
        this.documents = this.activeLibraryId
          ? await listKnowledgeDocuments(this.activeLibraryId)
          : [];
        if (
          !this.documents.some((item) => item.id === this.selectedDocumentId)
        ) {
          this.selectedDocumentId = null;
          this.chunks = [];
        }
        await this.refreshIndexStatus();
      } finally {
        this.documentsLoading = false;
      }
    },

    async refreshIndexStatus() {
      this.indexStatus = this.activeLibraryId
        ? await getKnowledgeIndexStatus(this.activeLibraryId)
        : null;
    },

    async selectDocument(documentId: string) {
      if (!this.activeLibraryId) return;
      this.selectedDocumentId = documentId;
      this.chunksLoading = true;
      try {
        this.chunks = await listKnowledgeChunks(
          this.activeLibraryId,
          documentId
        );
      } finally {
        this.chunksLoading = false;
      }
    },

    async createLibrary(
      name: string,
      description?: string,
      config?: KnowledgeLibraryIndexConfig
    ) {
      const library = await createKnowledgeLibrary(name, description, config);
      await this.refreshLibraries(library.id);
      return library;
    },

    async updateActiveLibrary(update: KnowledgeLibraryUpdate) {
      if (!this.activeLibraryId) return null;
      const library = await updateKnowledgeLibrary(
        this.activeLibraryId,
        update
      );
      await this.refreshLibraries(library.id);
      return library;
    },

    async applyActiveLibraryConfig(config: KnowledgeLibraryIndexConfig) {
      if (!this.activeLibraryId) return 0;
      const count = await applyKnowledgeLibraryConfig(
        this.activeLibraryId,
        config
      );
      this.results = [];
      this.searchTraces = [];
      this.selectedResultId = null;
      await this.refreshLibraries(this.activeLibraryId);
      return count;
    },

    async deleteActiveLibrary() {
      if (!this.activeLibraryId) return;
      await deleteKnowledgeLibrary(this.activeLibraryId);
      this.results = [];
      await this.refreshLibraries();
    },

    async importFiles(
      files: Array<{
        sourcePath: string;
        title: string;
        mimeType: string;
        content: string;
      }>
    ): Promise<{ imported: number; failures: KnowledgeImportFailure[] }> {
      if (!this.activeLibraryId) return { imported: 0, failures: [] };
      this.importing = true;
      this.importProcessed = 0;
      this.importTotal = files.length;
      let imported = 0;
      const failures: KnowledgeImportFailure[] = [];
      try {
        for (const file of files) {
          try {
            await ingestKnowledgeDocument({
              libraryId: this.activeLibraryId,
              ...file,
            });
            imported += 1;
          } catch (error) {
            failures.push({
              sourcePath: file.sourcePath,
              fileName: file.sourcePath.split(/[\\/]/).pop() || file.sourcePath,
              stage: "ingest",
              message: error instanceof Error ? error.message : String(error),
            });
          } finally {
            this.importProcessed += 1;
          }
        }
        this.results = [];
        this.selectedResultId = null;
        await this.refreshLibraries(this.activeLibraryId);
        return { imported, failures };
      } finally {
        this.importing = false;
      }
    },

    async deleteDocument(documentId: string) {
      if (!this.activeLibraryId) return;
      await deleteKnowledgeDocument(this.activeLibraryId, documentId);
      if (this.selectedDocumentId === documentId) {
        this.selectedDocumentId = null;
        this.chunks = [];
      }
      this.results = [];
      this.selectedResultId = null;
      await this.refreshLibraries(this.activeLibraryId);
    },

    async updateDocumentTags(documentId: string, tags: string[]) {
      if (!this.activeLibraryId) return null;
      const document = await updateKnowledgeDocumentTags(
        this.activeLibraryId,
        documentId,
        tags
      );
      const index = this.documents.findIndex((item) => item.id === documentId);
      if (index >= 0) this.documents[index] = document;
      return document;
    },

    async rebuild() {
      if (!this.activeLibraryId) return 0;
      const count = await rebuildKnowledgeLibrary(this.activeLibraryId);
      this.results = [];
      this.selectedResultId = null;
      await this.refreshLibraries(this.activeLibraryId);
      return count;
    },

    async search(
      query: string,
      strategy: KnowledgeSearchStrategy = "auto",
      limit = 12,
      libraryIds?: string[]
    ) {
      const targetLibraryIds =
        libraryIds?.length || !this.activeLibraryId
          ? (libraryIds ?? [])
          : [this.activeLibraryId];
      if (!targetLibraryIds.length || !query.trim()) {
        this.results = [];
        this.searchTraces = [];
        return [];
      }
      this.searching = true;
      try {
        const execution = await searchKnowledgeDetailed({
          query: query.trim(),
          libraryIds: targetLibraryIds,
          strategy,
          limit,
          minScore: 0,
        });
        this.results = execution.results;
        this.searchTraces = execution.traces;
        this.selectedResultId = this.results[0]?.chunkId || null;
        return this.results;
      } catch (error) {
        errorHandler.error(error, "检索知识资料库失败");
        this.results = [];
        this.searchTraces = [];
        this.selectedResultId = null;
        return [];
      } finally {
        this.searching = false;
      }
    },

    selectResult(chunkId: string) {
      this.selectedResultId = chunkId;
    },
  },
});
