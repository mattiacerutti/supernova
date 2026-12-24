# Desktop icons

Choose the variant under [apps/desktop/icons](../../apps/desktop/icons/) before editing. Development uses `dev`. Stable packaging and preview/start use `prod`. A nightly version defaults to `nightly`. An explicit `--variant` takes precedence over `SUPERNOVA_ICON_VARIANT` and the version.

## Source artwork

Each variant supplies its own three inputs. Changing the shared logo at the root has no effect on generation.

| Input        | Where it appears                                                                       | What to preserve                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `macos.icon` | Packaged macOS app                                                                     | Icon Composer bundle with Liquid Glass and theme support.                                                                        |
| `macos.png`  | macOS surfaces that need a rendered image, including the development Dock and DMG icon | Export at 1024 × 1024 from Icon Composer.                                                                                        |
| `icon.png`   | Windows and Linux                                                                      | Use the logo and normal background. Omit the Mac export's diagonal lighting and leave corners square. The generator rounds them. |

## Regenerating

Run `bun run --filter @supernova/desktop generate:icons` for the version's default, or `bun run --filter @supernova/desktop generate:icons:dev` for development. Development startup can reuse stale icons.

The [generator](../../apps/desktop/scripts/generate-icons.ts) replaces `apps/desktop/resources/icons` each time it generates a variant. Make corrections in the source artwork. Check the selected variant at small sizes as well as full size.
