import {mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import {Folders} from "@supernova/agent-runtime/features/folders/natives/folders";
import {cleanupTempDirs} from "@tests/support/async";
import {createProjectFixture} from "@tests/support/folders";

const folders = new Folders();

describe("suggesting local folders", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    cleanupTempDirs(tempDirs);
  });

  it("suggests matching child directories for an absolute path query while ignoring hidden folders and files", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "supernova-folders-"));
    tempDirs.push(tempDir);
    await mkdir(join(tempDir, "alpha"));
    await mkdir(join(tempDir, "beta"));
    await mkdir(join(tempDir, ".alpha-hidden"));
    await writeFile(join(tempDir, "alpha.txt"), "not a directory");

    const result = await folders.listSuggestions({query: join(tempDir, "al")});

    expect(result.query).toBe(join(tempDir, "al"));
    expect(result.queryPathType).toBe("missing");
    expect(result.suggestions).toEqual([{name: "alpha", path: join(tempDir, "alpha").split(sep).join("/")}]);

    const directoryResult = await folders.listSuggestions({query: `${tempDir}/`});
    expect(directoryResult.suggestions.map((suggestion) => suggestion.name)).toEqual([".alpha-hidden", "alpha", "beta"]);
  });

  it("reports the exact query path type", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "supernova-folders-"));
    tempDirs.push(tempDir);
    const filePath = join(tempDir, "file.txt");
    const folderPath = join(tempDir, "folder");
    await writeFile(filePath, "not a directory");
    await mkdir(folderPath);

    await expect(folders.listSuggestions({query: join(tempDir, "missing")})).resolves.toMatchObject({queryPathType: "missing"});
    await expect(folders.listSuggestions({query: filePath})).resolves.toMatchObject({queryPathType: "file"});
    await expect(folders.listSuggestions({query: folderPath})).resolves.toMatchObject({queryPathType: "directory"});
  });
});

describe("listing workspace file references", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    cleanupTempDirs(tempDirs);
  });

  async function createTrackedProjectFixture(): Promise<string> {
    const tempDir = await createProjectFixture();
    tempDirs.push(tempDir);
    return tempDir;
  }

  it("returns fuzzy-ranked file reference suggestions", async () => {
    const tempDir = await createTrackedProjectFixture();

    const result = await folders.listFiles({projectPath: tempDir, query: "button"});

    expect(result.query).toBe("button");
    expect(result.items).toEqual([
      {
        path: "@src/components/button.tsx",
        subtitle: "src/components",
        title: "button.tsx",
      },
    ]);

    await expect(folders.listFiles({projectPath: tempDir, query: "ignored"})).resolves.toMatchObject({items: []});
  });

  it("returns directory suggestions with trailing slashes", async () => {
    const tempDir = await createTrackedProjectFixture();

    const result = await folders.listFiles({projectPath: tempDir, query: "components"});

    expect(result.items[0]).toEqual({
      path: "@src/components/",
      subtitle: "src",
      title: "components",
    });
  });

  it("scopes slash queries to the typed directory prefix", async () => {
    const tempDir = await createTrackedProjectFixture();

    const result = await folders.listFiles({projectPath: tempDir, query: "src/but"});

    expect(result.items).toEqual([
      {
        path: "@src/components/button.tsx",
        subtitle: "src/components",
        title: "button.tsx",
      },
    ]);
  });

  it("accepts backslash-delimited file reference queries", async () => {
    const tempDir = await createTrackedProjectFixture();

    const result = await folders.listFiles({projectPath: tempDir, query: String.raw`src\but`});

    expect(result.items).toEqual([
      {
        path: "@src/components/button.tsx",
        subtitle: "src/components",
        title: "button.tsx",
      },
    ]);
  });

  it("falls back to full-path search when a slash query does not start with an existing directory", async () => {
    const tempDir = await createTrackedProjectFixture();

    const result = await folders.listFiles({projectPath: tempDir, query: "feature-one/"});

    expect(result.items).toContainEqual({
      path: "@features/feature-one/operations/",
      subtitle: "features/feature-one",
      title: "operations",
    });
  });

  it("includes hidden paths while still respecting gitignore", async () => {
    const tempDir = await createTrackedProjectFixture();

    await expect(folders.listFiles({projectPath: tempDir, query: ".env"})).resolves.toMatchObject({
      items: [
        {
          path: "@.env",
          subtitle: undefined,
          title: ".env",
        },
      ],
    });
    await expect(folders.listFiles({projectPath: tempDir, query: "ignored"})).resolves.toMatchObject({items: []});
  });
});
