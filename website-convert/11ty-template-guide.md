# Eleventy + Sveltia Template Guide

> This is a template repo. `authors/` and `posts/` are optional examples. If the source website has no authors or posts, delete those folders and their related layouts, listing pages, CMS collections, and nav entries. Do not invent content to keep them.

## File map

| Path | Purpose |
|---|---|
| `pages/*.md` | Regular pages; layout and URL from `pages/pages.11tydata.js` |
| `posts/*.md` | Posts; layout, URL, `post` tag from `posts/posts.11tydata.js` |
| `authors/*.md` | Authors; layout, URL, `author` tag from `authors/authors.11tydata.js` |
| `_includes/layouts/` | TSX layouts |
| `_includes/components/` | Reusable TSX components |
| `_data/settings.yml` | Site settings |
| `eleventy.config.js` | Collections, passthrough copies, build config |
| `admin/config.yml` | Sveltia CMS fields |
| `_site/` | Generated output; never edit |

## Rules

- Markdown is plain content. Never put Nunjucks, Liquid, or TSX in `.md` files.
- Layout, URL, and tags belong in `*.11tydata.js`, not in `.tsx`.
- Put computed values in `_data/helpers.js`, `*.11tydata.js`, or `eleventy.config.js`.
- Use `{value}` for escaped text; use `html(content)` only for rendered Markdown.
- No client-side JavaScript unless requested.
- A new content type needs both Eleventy files and a Sveltia collection.

## Add a new collection: pets

Goal: `/pets/` lists pets and each pet has `/pets/<slug>/`. Both the listing and individual pets must work in Eleventy and Sveltia.

### 1. Add directory data

Create `pets/pets.11tydata.js`:

```js
export default {
  layout: "layouts/pet.tsx",
  tags: ["pet"],
  permalink: (data) => `/pets/${data.page.fileSlug}/`,
};
```

`tags: ["pet"]` creates `collections.pet` automatically. No `eleventy.config.js` change is needed for a simple list.

### 2. Add a sample pet

Create `pets/rover.md`:

```md
---
name: Rover
species: Dog
---
Rover is a friendly dog.
```

Add `image` and `imageAltText` only when the image actually exists in `assets/img/` or is a valid external URL. The sample omits them so the build does not emit a broken image.

### 3. Extend template types

Edit `_includes/types.ts`:

- Add `species?: string;` to `PageData`.
- Add `species?: string;` to `CollectionItem["data"]`.
- Add `pet: CollectionItem[];` to `PageData["collections"]`.

### 4. Add the detail layout

Create `_includes/layouts/pet.tsx`:

```tsx
import { html } from "jsx-async-runtime";
import { BackLink } from "../components/back-link";
import { Base } from "./base";
import type { PageData } from "../types";

export default function Pet(data: PageData) {
  const name = data.name ?? data.title ?? "";

  return (
    <Base {...data} section="pets">
      <h1>{name}</h1>
      {data.species && <p>{data.species}</p>}
      {data.image && (
        <img
          src={data.image}
          alt={data.imageAltText || name}
          loading="lazy"
          decoding="async"
        />
      )}
      {html(data.content ?? "")}
      <BackLink href="/pets/" label="Pets" />
    </Base>
  );
}
```

### 5. Add the listing layout

Create `_includes/layouts/pets.tsx`:

```tsx
import { Base } from "./base";
import type { PageData } from "../types";

export default function Pets(data: PageData) {
  return (
    <Base {...data} section="pets">
      <h1>{data.title}</h1>
      <ul>
        {data.collections.pet.map((pet) => (
          <li>
            <a href={pet.url}>{pet.data.name}</a>
            {pet.data.species && ` — ${pet.data.species}`}
          </li>
        ))}
      </ul>
    </Base>
  );
}
```

### 6. Add the listing page

Create `pages/pets.md`:

```md
---
title: Pets
description: All pets.
layout: layouts/pets.tsx
permalink: /pets/index.html
eleventyNavigation:
  key: pets
  title: Pets
  order: 4
---
```

Do not create a separate Sveltia file collection for this page. The existing `pages` collection already edits `pages/pets.md`; the layout override stays in front matter, following the `pages/blog.md` pattern.

### 7. Add the Sveltia collection

Append to `admin/config.yml` under `collections:`:

```yaml
  - name: "pets"
    label: "Pets"
    label_singular: "Pet"
    folder: "pets"
    create: true
    slug: "{{fields.name}}"
    fields:
      - { label: "Name", name: "name", widget: "string" }
      - { label: "Species", name: "species", widget: "string" }
      - {
          label: "Image",
          name: "image",
          widget: "image",
          required: false,
          hint: "Optional pet photo uploaded to assets/img.",
        }
      - {
          label: "Image Alt Text",
          name: "imageAltText",
          widget: "string",
          required: false,
        }
      - { label: "Body", name: "body", widget: "markdown" }
```

CMS field names must match Markdown front matter names exactly. `body` is the Markdown body. `pets/pets.11tydata.js` supplies layout, URL, and tag, so those are not CMS fields.

Use `slug: "{{fields.name}}"` because this collection has no `title` field; `{{slug}}` can fall back to a random UUID when it cannot derive a slug.

### 8. Optional custom ordering

Only if the simple tag collection is insufficient, add a collection in `eleventy.config.js`:

```js
eleventyConfig.addCollection("petsBySpecies", (collection) =>
  collection
    .getFilteredByTag("pet")
    .sort((a, b) => a.data.name.localeCompare(b.data.name)),
);
```

Then read `data.collections.petsBySpecies` in the listing layout.

## Verify

```sh
bun run build
bun run typecheck
bun test
```

Check:

- `_site/pets/index.html` exists and lists pets.
- `_site/pets/rover/index.html` exists and shows the pet.
- `_site/admin/config.yml` exists.
- `bun test` validates `admin/config.yml` against the Sveltia schema.
- Markdown front matter and CMS field names match.

## Common mistakes

- Adding a CMS collection without `pets/pets.11tydata.js`: no layout or URL.
- Adding `pets/*.md` without `tags: ["pet"]`: the listing is empty.
- Forgetting `_includes/types.ts`: TypeScript errors.
- Mismatching CMS and front matter field names: data does not render.
- Editing `_site/`: it is overwritten by the next build.
- Adding template syntax or client-side JavaScript: violates the starter contract.
