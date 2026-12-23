// SPDX-FileCopyrightText: 2026 The Inkdex maintainers
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  ContentRating,
  type Chapter,
  type ChapterDetails,
  type ChapterUpdatesCarouselItem,
  type DiscoverSectionItem,
  type PagedResults,
  type SearchResultItem,
  type SourceManga,
  type Tag,
  type TagSection,
} from "@paperback/types";
import type { CheerioAPI } from "cheerio";

import type { MangaWorldGeneric } from "./main";
import { filter, tags, types } from "./main";
import {
  MONTHS,
  type ChapterRow,
  type Genre,
  type LatestChapter,
  type LatestUpdate,
  type MangaCard,
  type MangaMetadata,
  type MangaPage,
  type OptionItem,
  type PagedCards,
  type PagedLatest,
  type Selection,
  type TopItem,
  type TrendingChapter,
} from "./models";

type SectionResult = { items: DiscoverSectionItem[]; metadata: MangaMetadata | undefined };

export class Parsers {
  mapGenresToTags(genres: Genre[]): Tag[] {
    return genres.map((genre) => ({ id: genre.slug, title: genre.name }));
  }

  contentRating(source: MangaWorldGeneric, genreSlugs: string[]): ContentRating {
    return source.defaultContentRating === ContentRating.ADULT
      ? ContentRating.ADULT
      : tags.getRating(genreSlugs);
  }

  parseMangaDetails(
    page: MangaPage,
    mangaId: string,
    shareURL: string,
    source: MangaWorldGeneric,
  ): SourceManga {
    const tagSections: TagSection[] = [
      { id: "genres", title: "genres", tags: this.mapGenresToTags(page.genres) },
    ];
    return {
      mangaId,
      mangaInfo: {
        artist: page.artists,
        thumbnailUrl: page.image,
        synopsis: page.synopsis,
        primaryTitle: page.title,
        contentRating: this.contentRating(
          source,
          page.genres.map((g) => g.slug),
        ),
        status: page.status,
        author: page.authors,
        tagGroups: tagSections,
        secondaryTitles: page.altTitles,
        additionalInfo: { subs: page.fansub ?? "Ufficiale" },
        shareUrl: shareURL,
      },
    };
  }

  parseChapters(rows: ChapterRow[], sourceManga: SourceManga): Chapter[] {
    return rows.map((row) => ({
      chapterId: row.id,
      sourceManga: sourceManga,
      langCode: "it",
      chapNum: row.chapNum,
      title: row.name,
      version: sourceManga.mangaInfo.additionalInfo?.subs ?? "",
      publishDate: row.date,
      ...(row.volume !== undefined ? { volume: row.volume } : {}),
      ...(row.volumeName ? { additionalInfo: { name: row.volumeName } } : {}),
    }));
  }

  parseChapterDetails(pages: string[], chapter: Chapter): ChapterDetails {
    if (pages.length === 0) {
      throw new Error("Nessuna pagina trovata nel capitolo");
    }
    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: pages,
    };
  }

  parseSearchResults(
    excluded: { generi: string[]; tipi: string[] },
    source: MangaWorldGeneric,
    metadata: MangaMetadata | undefined,
    cards: PagedCards,
  ): PagedResults<SearchResultItem> {
    const page = metadata?.page ?? 1;
    const results: SearchResultItem[] = cards.items
      .filter(
        (item) =>
          !types.excludedTypes(item.type, excluded.tipi) &&
          !tags.excludedTags(
            item.genres.map((g) => g.slug),
            excluded.generi,
          ),
      )
      .map((item) => ({
        imageUrl: item.image,
        title: item.title,
        subtitle: item.authors,
        mangaId: item.id,
        contentRating: this.contentRating(
          source,
          item.genres.map((g) => g.slug),
        ),
      }));
    return {
      items: results,
      metadata: cards.hasNext ? { page: page + 1 } : undefined,
    };
  }

  async parseTypeSection(
    source: MangaWorldGeneric,
    metadata: MangaMetadata | undefined,
  ): Promise<SectionResult> {
    await filter.populateFilter(source);
    const mangaType: DiscoverSectionItem[] = [];
    filter
      .getMangaTypeFilter()
      .filter((option) => !types.blacklistedType(option.value))
      .forEach((filterItem) => {
        const getExcludedTypeObject = {
          ...Object.fromEntries(
            filter
              .getMangaTypeFilter()
              .filter((option) => types.blacklistedType(option.value))
              .map((item) => [item.id, "excluded" as const]),
          ),
          [filterItem.id]: "included" as const,
        } as Record<string, "included" | "excluded">;
        mangaType.push({
          type: "genresCarouselItem",
          searchQuery: {
            title: "",
            metadata: {
              type: getExcludedTypeObject,
            },
          },
          name: filterItem.value,
          metadata: metadata,
          contentRating: ContentRating.EVERYONE,
        });
      });
    return {
      items: mangaType,
      metadata: undefined,
    };
  }
  async parseGenreSection(
    source: MangaWorldGeneric,
    metadata: MangaMetadata | undefined,
  ): Promise<SectionResult> {
    await filter.populateFilter(source);
    const allGenres: DiscoverSectionItem[] = [];
    filter
      .getGenreFilter()
      .filter((option) => !tags.blacklistedTags([option.id]))
      .forEach((filterItem) => {
        const getExcludedValueObject = {
          ...Object.fromEntries(
            filter
              .getGenreFilter()
              .filter((option) => tags.blacklistedTags([option.id]))
              .map((item) => [item.id, "excluded" as const]),
          ),
          [filterItem.id]: "included" as const,
        } as Record<string, "included" | "excluded">;
        allGenres.push({
          type: "genresCarouselItem",
          searchQuery: {
            title: "",
            metadata: {
              genres: getExcludedValueObject,
            },
          },
          name: filterItem.value,
          metadata: metadata,
          contentRating:
            source.defaultContentRating === ContentRating.ADULT
              ? ContentRating.ADULT
              : tags.getRating([filterItem.value]),
        });
      });
    return {
      items: allGenres,
      metadata: undefined,
    };
  }

  async parseArchiveSection(
    source: MangaWorldGeneric,
    metadata: MangaMetadata | undefined,
    sort: string,
    genres: string[] = [],
  ): Promise<SectionResult> {
    const page = metadata?.page ?? 1;
    const hidden = (Application.getState("hide_tags") as string[] | undefined) ?? [];
    const url = source.requestManager.buildArchiveURL(source, {
      page,
      sort,
      genres,
      excludeGenres: hidden,
    });
    const $ = await source.requestManager.fetchHTML(url);
    const cards = this.parseArchive($, source.base_url);
    return {
      items: this.parseSection(page + 1, source, cards),
      metadata: cards.hasNext ? { page: page + 1 } : undefined,
    };
  }

  async parseMostReadSection(
    metadata: MangaMetadata | undefined,
    source: MangaWorldGeneric,
  ): Promise<SectionResult> {
    return this.parseArchiveSection(source, metadata, "most_read");
  }

  async parseLastAddedSection(
    metadata: MangaMetadata | undefined,
    source: MangaWorldGeneric,
    favTags: boolean,
  ): Promise<SectionResult> {
    const genres = favTags
      ? ((Application.getState("fav_tags_new") as string[] | undefined) ?? [])
      : [];
    return this.parseArchiveSection(source, metadata, "newest", genres);
  }

  parseSection(page: number, source: MangaWorldGeneric, cards: PagedCards): DiscoverSectionItem[] {
    const latest: DiscoverSectionItem[] = [];
    for (const item of cards.items) {
      const slugs = item.genres.map((g) => g.slug);
      if (!tags.blacklistedTags(slugs) && !types.blacklistedType(item.type)) {
        latest.push({
          metadata: { page: page },
          subtitle: item.authors,
          type: "simpleCarouselItem",
          contentRating: this.contentRating(source, slugs),
          imageUrl: item.image,
          mangaId: item.id,
          title: item.title,
        });
      }
    }
    return latest;
  }

  async parseMonthTrending(source: MangaWorldGeneric): Promise<SectionResult> {
    const $ = await source.requestManager.fetchHTML(source.base_url);
    const items: DiscoverSectionItem[] = this.parseTopList($, "month", source.base_url).map(
      (manga) => ({
        type: "featuredCarouselItem",
        mangaId: manga.id,
        imageUrl: manga.image,
        title: manga.title,
        supertitle: manga.type.length > 0 ? manga.type.toUpperCase() : undefined,
        summary: `${manga.views} letture questo mese`,
        infoItems: [{ symbol: "star.fill", text: manga.rating || "-" }],
        contentRating: source.defaultContentRating,
      }),
    );
    return { items, metadata: undefined };
  }

  async parseTrendingChaptersSection(source: MangaWorldGeneric): Promise<SectionResult> {
    const $ = await source.requestManager.fetchHTML(source.base_url);
    const trending = this.parseTrendingChapters($, source.base_url);

    const mangaIds = [...new Set(trending.map((t) => t.mangaId))];
    const chaptersByManga = new Map<string, ChapterRow[]>();
    await Promise.all(
      mangaIds.map(async (id) => {
        try {
          const page = await source.requestManager.fetchHTML(`${source.base_url}/manga/${id}`);
          chaptersByManga.set(id, this.parseChapterList(page));
        } catch {
          chaptersByManga.set(id, []);
        }
      }),
    );

    const items: ChapterUpdatesCarouselItem[] = [];
    for (const item of trending) {
      const rows = chaptersByManga.get(item.mangaId) ?? [];
      const chapter =
        rows.find((r) => r.name === item.chapterName) ??
        rows.find((r) => r.chapNum === item.chapNum);
      if (!chapter) continue; // senza id non si può aprire il capitolo
      items.push({
        type: "chapterUpdatesCarouselItem",
        chapterId: chapter.id,
        mangaId: item.mangaId,
        title: item.title,
        subtitle: item.chapterName,
        imageUrl: item.image,
        publishDate: chapter.date,
        contentRating: source.defaultContentRating,
      });
    }
    return { items, metadata: undefined };
  }

  async parseChapterUpdateSection(
    metadata: MangaMetadata | undefined,
    source: MangaWorldGeneric,
  ): Promise<SectionResult> {
    const page = metadata?.page ?? 1;
    const url = page > 1 ? `${source.base_url}/?page=${page}` : source.base_url;
    const $ = await source.requestManager.fetchHTML(url);
    const latest = this.parseLatestUpdates($, source.base_url);
    const items: ChapterUpdatesCarouselItem[] = [];
    for (const manga of latest.items) {
      const chapter = manga.chapters[0];
      if (!chapter) continue;
      items.push({
        type: "chapterUpdatesCarouselItem",
        chapterId: chapter.id,
        mangaId: manga.mangaId,
        title: manga.title,
        subtitle: chapter.title,
        imageUrl: manga.image,
        publishDate: chapter.date ?? new Date(),
        contentRating: source.defaultContentRating,
      });
    }
    return { items, metadata: latest.hasNext ? { page: page + 1 } : undefined };
  }
  parseLatestUpdates($: CheerioAPI, baseUrl: string): PagedLatest {
    const items: LatestUpdate[] = [];
    $("section.latest article.card").each((_, el) => {
      const card = $(el);
      const mangaId = this.mangaIdFromHref(card.find("a.card-cover").attr("href"));
      if (!mangaId) return;
      const chapters: LatestChapter[] = [];
      card.find("ul.ch-list a.ch").each((__, a) => {
        const link = $(a);
        const id = /\/read\/([0-9a-f]+)/i.exec(link.attr("href") ?? "")?.[1];
        if (!id) return;
        const datetime = link.find("time[datetime]").attr("datetime");
        const date = datetime ? new Date(datetime) : undefined;
        chapters.push({
          id,
          title: this.clean(link.attr("title") ?? "") || this.clean(link.find(".ch-name").text()),
          ...(date && !isNaN(date.valueOf()) ? { date } : {}),
        });
      });
      items.push({
        mangaId,
        title: this.clean(card.find(".card-title a").first().text()),
        image: this.absoluteUrl(card.find("a.card-cover img").first().attr("src"), baseUrl),
        chapters,
      });
    });
    return { items, hasNext: this.hasNextPage($) };
  }

  parseTrendingChapters($: CheerioAPI, baseUrl: string): TrendingChapter[] {
    const items: TrendingChapter[] = [];
    $("#hero article.slide").each((_, el) => {
      const slide = $(el);
      const link = slide.find(".slide-title a").first();
      const mangaId = this.mangaIdFromHref(link.attr("href"));
      const chapterName = this.clean(slide.find("p.slide-chapter").first().text());
      if (!mangaId) return;
      items.push({
        mangaId,
        title: this.clean(link.text()),
        image: this.absoluteUrl(
          slide.find("img.slide-cover, .slide-cover img").first().attr("src"),
          baseUrl,
        ),
        chapterName,
        chapNum: this.chapterNumber(chapterName) ?? 1,
      });
    });
    return items;
  }

  parseTopList($: CheerioAPI, panel: "day" | "month" | "total", baseUrl: string): TopItem[] {
    const items: TopItem[] = [];
    $(`#top-panel-${panel} a.top-item`).each((_, el) => {
      const item = $(el);
      const id = this.mangaIdFromHref(item.attr("href"));
      if (!id) return;
      items.push({
        id,
        title: this.clean(item.find(".top-name").first().text()),
        image: this.absoluteUrl(item.find("img").first().attr("src"), baseUrl),
        type: this.clean(item.find(".top-meta").first().text()).toLowerCase(),
        views: this.clean(item.find(".top-views strong").first().text()),
        rating: this.clean(item.find(".rating-chip strong").first().text()),
      });
    });
    return items;
  }

  parseFilterOptions($: CheerioAPI, name: string): OptionItem[] {
    const result: OptionItem[] = [];
    $(`form[data-filters] input[name="${name}"]`).each((_, el) => {
      const id = ($(el).attr("value") ?? "").trim();
      const value = this.clean($(el).closest("label").find(".check-label").text());
      if (id && value) result.push({ id, value });
    });
    return result;
  }

  parseReaderPages($: CheerioAPI, baseUrl: string): string[] {
    return $("img.reader-page, img[data-reader-image]")
      .map((_, el) => this.absoluteUrl($(el).attr("data-src") ?? $(el).attr("src"), baseUrl))
      .get()
      .filter((src) => src.length > 0);
  }

  parseChapterList($: CheerioAPI): ChapterRow[] {
    const rows: ChapterRow[] = [];
    $("li.ch-row").each((_, el) => {
      const row = $(el);
      const link = row.find("a.ch").first();
      const id =
        row.attr("data-chapter") ?? /\/read\/([0-9a-f]+)/i.exec(link.attr("href") ?? "")?.[1];
      if (!id) return;
      const name =
        this.clean(link.find(".ch-name").first().text()) ||
        this.clean(link.find(".ch-label").first().text()) ||
        this.clean(link.attr("title") ?? "");
      const volume = this.volumeOf(row.closest("ul.ch-list"));
      const volumeFromName = /vol(?:ume|\.)?\s*(\d+(?:[.,]\d+)?)/i.exec(name)?.[1];
      if (volume.volume === undefined && volumeFromName) {
        volume.volume = Number(volumeFromName.replace(",", "."));
      }
      rows.push({
        id,
        name,
        chapNum: this.chapterNumber(name) ?? 1,
        date: this.parseItalianDate(link.find(".ch-date").first().text()),
        ...volume,
      });
    });
    return rows;
  }

  parseMangaPage($: CheerioAPI, baseUrl: string): MangaPage {
    const hero = $("section.manga-hero").first();
    const title = this.clean(hero.find("h1.manga-title").first().text());
    if (!title) throw new Error("Pagina manga non riconosciuta: titolo mancante");

    const altText = this.clean(hero.find("p.manga-alt").first().text()).replace(
      /^titoli alternativi:\s*/i,
      "",
    );

    const genres: Genre[] = [];
    hero.find("ul.hero-chips a").each((_, el) => {
      const name = this.clean($(el).text());
      const slug = this.queryValue($(el).attr("href"), "genre");
      if (name && slug) genres.push({ name, slug });
    });

    const fansubDd = this.fact($, hero, ["fansub", "fansubs"]);
    const fansub = this.clean(fansubDd.text());

    return {
      title,
      image: this.absoluteUrl(hero.find(".manga-cover img").first().attr("src"), baseUrl),
      synopsis: this.clean($("p.manga-plot").first().text()),
      authors: this.factList($, hero, ["autore", "autori"]),
      artists: this.factList($, hero, ["artista", "artisti"]),
      status: this.clean(this.fact($, hero, ["stato"]).text()),
      fansub: fansub.length > 0 ? fansub : null,
      altTitles: altText.length > 0 ? altText.split(/\s*,\s*/).filter((t) => t.length > 0) : [],
      genres,
    };
  }

  parseArchive($: CheerioAPI, baseUrl: string): PagedCards {
    const items: MangaCard[] = [];
    $("article.archive-card").each((_, el) => {
      const card = $(el);
      const href =
        card.find("a.card-cover").attr("href") ?? card.find(".card-title a").attr("href");
      const id = this.mangaIdFromHref(href);
      if (!id) return;
      const title =
        this.clean(card.find(".card-title a").first().text()) ||
        this.clean(card.find("a.card-cover").attr("title") ?? "");
      const img = card.find("a.card-cover img").first();
      items.push({
        id,
        title,
        image: this.absoluteUrl(img.attr("src") ?? img.attr("data-src"), baseUrl),
        authors: this.factList($, card, ["autore", "autori"]),
        type: this.clean(card.find(".card-tags a.tag").first().text()).toLowerCase(),
        genres: this.genresFrom($, card),
      });
    });
    return { items, hasNext: this.hasNextPage($) };
  }

  volumeOf(list: Selection): { volume?: number; volumeName?: string } {
    if (list.hasClass("single-chapters")) return {};
    const candidates = [
      list.prevAll("h2, h3, h4, summary, header, [class*=volume]").first(),
      list.parent().prevAll("h2, h3, h4, summary, header, [class*=volume]").first(),
      list
        .closest("details, [data-volume], .volume, [class*=volume-]")
        .find("summary, h2, h3, h4")
        .first(),
    ];
    for (const candidate of candidates) {
      const name = this.clean(candidate.text());
      const match = /volume\s*(\d+(?:[.,]\d+)?)/i.exec(name);
      if (match?.[1]) return { volume: Number(match[1].replace(",", ".")), volumeName: name };
      if (name.length > 0 && name.length < 60 && candidate.length > 0) {
        return { volumeName: name };
      }
    }
    return {};
  }

  chapterNumber(name: string): number | undefined {
    const match =
      /cap(?:itolo|\.)?\s*(\d+(?:[.,]\d+)?)/i.exec(name) ?? /(\d+(?:[.,]\d+)?)/.exec(name);
    return match?.[1] ? Number(match[1].replace(",", ".")) : undefined;
  }

  factList($: CheerioAPI, scope: Selection, labels: string[]): string {
    const dd = this.fact($, scope, labels);
    const links = dd
      .find("a")
      .map((_, a) => this.clean($(a).text()))
      .get()
      .filter((t) => t.length > 0);
    return links.length > 0 ? links.join(", ") : this.clean(dd.text());
  }

  fact($: CheerioAPI, scope: Selection, labels: string[]): Selection {
    const row = scope.find("dl.fact-list > div").filter((_, el) => {
      const label = this.clean($(el).find("dt").first().text()).replace(/:$/, "").toLowerCase();
      return labels.includes(label);
    });
    return row.first().find("dd").first();
  }

  genresFrom($: CheerioAPI, scope: Selection): Genre[] {
    const genres: Genre[] = [];
    scope.find('a[href*="genre="]').each((_, el) => {
      const slug = this.queryValue($(el).attr("href"), "genre");
      const name = this.clean($(el).text());
      if (slug && name) genres.push({ slug, name });
    });
    return genres;
  }

  queryValue(href: string | undefined, key: string): string {
    const match = new RegExp(`[?&]${key}=([^&#]+)`).exec(href ?? "");
    return match?.[1] ? decodeURIComponent(match[1].replace(/\+/g, " ")) : "";
  }

  mangaIdFromHref(href: string | undefined): string {
    const match = /\/manga\/(\d+\/[^/?#]+)/.exec(href ?? "");
    return match?.[1] ?? "";
  }

  absoluteUrl(src: string | undefined, baseUrl: string): string {
    if (!src) return "";
    if (/^https?:\/\//i.test(src)) return src;
    if (src.startsWith("//")) return `https:${src}`;
    if (src.startsWith("/")) return `${baseUrl}${src}`;
    return `${baseUrl}/${src}`;
  }

  parseItalianDate(text: string): Date {
    const match = /(\d{1,2})\s+([a-zà-ù]+)\s+(\d{4})/i.exec(text);
    const month = match?.[2] ? MONTHS[match[2].toLowerCase()] : undefined;
    if (!match?.[1] || !match[3] || month === undefined) return new Date();
    return new Date(Number(match[3]), month, Number(match[1]));
  }

  clean = (text: string): string => text.replace(/\s+/g, " ").trim();

  hasNextPage($: CheerioAPI): boolean {
    return $('nav#pager a[rel="next"], nav.pager a[rel="next"]').length > 0;
  }
}
