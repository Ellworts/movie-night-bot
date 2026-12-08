import crypto from 'crypto';
import mongoose, { Schema, Document, Types } from 'mongoose';

export type ReactionType = 'like' | 'dislike';
export type WatchlistSource = 'letterboxd' | 'bot';

export interface UserSettings {
  excludedGenres: string[];
  maxRuntime: number | null;
  releaseYearFrom: number | null;
  releaseYearTo: number | null;
  minRating: number | null;
  genreDiversity: boolean;
  showWatchedDate?: boolean;
}

export interface IWatchlistEntry {
  id: string;
  title: string;
  year: number | null;
  letterboxdUri: string | null;
  tmdbId: number | null;
  source?: WatchlistSource;
}

export interface IWatchedEntry {
  id: string;
  title: string;
  year: number | null;
  letterboxdUri: string | null;
  tmdbId: number | null;
  genreIds?: number[];
  reaction: ReactionType | null;
  watchedAt: Date;
}

export interface IGenreWeight {
  id: number;
  w: number;
}

export interface ITasteProfile {
  genreWeights: IGenreWeight[];
  seedTmdbIds: number[];
  ratedCount: number;
  computedAt: Date | null;
  implicit: Map<string, number> | Record<string, number>;
}

export interface ISelectedEntry {
  id: string;
  title: string;
  year: number | null;
  letterboxdUri: string | null;
  tmdbId: number | null;
  selectedAt: Date;
  notificationSent: boolean;
}

export interface IDeckShortlistEntry {
  id: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  genres: string[];
  genreIds: number[];
  runtime: number | null;
  tmdbRating: number | null;
  overview: string | null;
  posterUrl: string | null;
  trailerUrl: string | null;
  letterboxdUri: string | null;
  tmdbId: number | null;
  hue: number;
  addedAt: Date;
}

export interface IUser extends Document {
  _id: Types.ObjectId;
  telegramId: number;
  letterboxdUsername?: string | null;
  settings: UserSettings;
  watchlist: IWatchlistEntry[];
  watched: IWatchedEntry[];
  selected: ISelectedEntry[];
  deckShortlist?: IDeckShortlistEntry[];
  tasteProfile?: ITasteProfile;
}

/**
 * Generates a compact deterministic 12-hex-char movie ID from title and year.
 */
export function buildMovieId(title: string, year: number | null | undefined): string {
  const normalized = `${title.trim().toLowerCase()}::${year ?? ''}`;
  return crypto.createHash('md5').update(normalized).digest('hex').slice(0, 12);
}

const UserSettingsSchema = new Schema<UserSettings>(
  {
    excludedGenres: { type: [String], default: [] },
    maxRuntime: { type: Number, default: null },
    releaseYearFrom: { type: Number, default: null },
    releaseYearTo: { type: Number, default: null },
    minRating: { type: Number, default: null },
    genreDiversity: { type: Boolean, default: true },
    showWatchedDate: { type: Boolean, default: false },
  },
  { _id: false }
);

const WatchlistEntrySchema = new Schema<IWatchlistEntry>(
  {
    id: { type: String, required: true },
    title: { type: String, required: true },
    year: { type: Number, default: null },
    letterboxdUri: { type: String, default: null },
    tmdbId: { type: Number, default: null },
    source: { type: String, enum: ['letterboxd', 'bot'], default: 'letterboxd' },
  },
  { _id: false }
);

const WatchedEntrySchema = new Schema<IWatchedEntry>(
  {
    id: { type: String, required: true },
    title: { type: String, required: true },
    year: { type: Number, default: null },
    letterboxdUri: { type: String, default: null },
    tmdbId: { type: Number, default: null },
    genreIds: { type: [Number], default: undefined },
    reaction: { type: String, enum: ['like', 'dislike', null], default: null },
    watchedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const GenreWeightSchema = new Schema<IGenreWeight>(
  {
    id: { type: Number, required: true },
    w: { type: Number, required: true },
  },
  { _id: false }
);

const TasteProfileSchema = new Schema<ITasteProfile>(
  {
    genreWeights: { type: [GenreWeightSchema], default: [] },
    seedTmdbIds: { type: [Number], default: [] },
    ratedCount: { type: Number, default: 0 },
    computedAt: { type: Date, default: null },
    implicit: { type: Map, of: Number, default: {} },
  },
  { _id: false }
);

const SelectedEntrySchema = new Schema<ISelectedEntry>(
  {
    id: { type: String, required: true },
    title: { type: String, required: true },
    year: { type: Number, default: null },
    letterboxdUri: { type: String, default: null },
    tmdbId: { type: Number, default: null },
    selectedAt: { type: Date, default: Date.now },
    notificationSent: { type: Boolean, default: false },
  },
  { _id: false }
);

const DeckShortlistEntrySchema = new Schema<IDeckShortlistEntry>(
  {
    id: { type: String, required: true },
    title: { type: String, required: true },
    originalTitle: { type: String, default: null },
    year: { type: Number, default: null },
    genres: { type: [String], default: [] },
    genreIds: { type: [Number], default: [] },
    runtime: { type: Number, default: null },
    tmdbRating: { type: Number, default: null },
    overview: { type: String, default: null },
    posterUrl: { type: String, default: null },
    trailerUrl: { type: String, default: null },
    letterboxdUri: { type: String, default: null },
    tmdbId: { type: Number, default: null },
    hue: { type: Number, default: 210 },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const UserSchema = new Schema<IUser>(
  {
    telegramId: { type: Number, required: true, unique: true, index: true },
    letterboxdUsername: { type: String, default: null },
    settings: {
      type: UserSettingsSchema,
      default: () => ({
        excludedGenres: [],
        maxRuntime: null,
        releaseYearFrom: null,
        releaseYearTo: null,
        minRating: null,
        genreDiversity: true,
        showWatchedDate: false,
      }),
    },
    watchlist: { type: [WatchlistEntrySchema], default: [] },
    watched: { type: [WatchedEntrySchema], default: [] },
    selected: { type: [SelectedEntrySchema], default: [] },
    deckShortlist: { type: [DeckShortlistEntrySchema], default: [] },
    tasteProfile: { type: TasteProfileSchema, default: undefined },
  },
  { versionKey: false }
);

export const UserModel = mongoose.model<IUser>('User', UserSchema);
