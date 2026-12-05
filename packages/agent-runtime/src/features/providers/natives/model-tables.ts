import type {CredentialStore, ModelsStore} from "@earendil-works/pi-ai";

/** The models exist before any host, the tables only once `ModelTablesStore` opens: these forward to them then. */
export class ModelTables {
  private target: {readonly credentials: CredentialStore; readonly modelsStore: ModelsStore} | undefined;

  public attach(target: {readonly credentials: CredentialStore; readonly modelsStore: ModelsStore}): () => void {
    this.target = target;
    return () => {
      if (this.target === target) this.target = undefined;
    };
  }

  public readonly credentials: CredentialStore = {
    read: (providerId, options) => this.open().credentials.read(providerId, options),
    list: (options) => this.open().credentials.list(options),
    modify: (providerId, fn, options) => this.open().credentials.modify(providerId, fn, options),
    delete: (providerId, options) => this.open().credentials.delete(providerId, options),
  };

  public readonly modelsStore: ModelsStore = {
    read: (providerId, options) => this.open().modelsStore.read(providerId, options),
    write: (providerId, entry, options) => this.open().modelsStore.write(providerId, entry, options),
    delete: (providerId, options) => this.open().modelsStore.delete(providerId, options),
  };

  private open(): {readonly credentials: CredentialStore; readonly modelsStore: ModelsStore} {
    if (!this.target) throw new Error("The credential store is not open.");
    return this.target;
  }
}
