import { InlineKeyboard } from 'grammy';
import { InlineKeyboardMarkup } from 'grammy/types';
import { escapeHtml } from './formatters';

export type ButtonStyle = 'primary' | 'success' | 'danger' | 'link';
export type ButtonAlign = 'left' | 'center' | 'right';

export interface BotApi103ButtonOptions {
  style?: ButtonStyle;
  disabled?: boolean;
  iconCustomEmojiId?: string;
}

interface RichRowEntry {
  align: ButtonAlign;
  buttons: Array<{
    text: string;
    type: 'callback_data' | 'url' | 'web_app' | 'copy_text' | 'disabled';
    payload?: string;
    style?: ButtonStyle;
    disabled?: boolean;
  }>;
}

/**
 * Keyboard builder backed by grammY's native `InlineKeyboard` (with Bot API `style`, `disabled`, `copy_text`, `icon`, `force_reply`).
 */
export class SmartKeyboard {
  private readonly kb = new InlineKeyboard();
  private richRows: RichRowEntry[] = [{ align: 'center', buttons: [] }];

  private lastRowLength(): number {
    const rows = this.kb.inline_keyboard;
    return rows.length > 0 ? rows[rows.length - 1].length : 0;
  }

  private currentRichRow(): RichRowEntry {
    if (this.richRows.length === 0) {
      this.richRows.push({ align: 'center', buttons: [] });
    }
    return this.richRows[this.richRows.length - 1];
  }

  private applyCommonModifiers(options?: BotApi103ButtonOptions): void {
    if (options?.style && options.style !== 'link') {
      this.kb.style(options.style);
    }
    if (options?.iconCustomEmojiId) {
      this.kb.icon(options.iconCustomEmojiId);
    }
  }

  /**
   * Adds a callback button (or a native `DisabledButton` if `options.disabled` is true).
   */
  public callback(
    text: string,
    data: string,
    options?: BotApi103ButtonOptions
  ): this {
    if (options?.disabled) {
      return this.disabled(text, options);
    }

    this.kb.text(text, data);
    this.applyCommonModifiers(options);
    this.currentRichRow().buttons.push({
      text,
      type: 'callback_data',
      payload: data,
      style: options?.style,
    });
    return this;
  }

  /**
   * Adds a URL button with optional Bot API styling.
   */
  public url(text: string, url: string, options?: BotApi103ButtonOptions): this {
    if (options?.disabled) {
      return this.disabled(text, options);
    }

    this.kb.url(text, url);
    this.applyCommonModifiers(options);
    this.currentRichRow().buttons.push({
      text,
      type: 'url',
      payload: url,
      style: options?.style,
    });
    return this;
  }

  /**
   * Adds a Web App (Telegram Mini App) button.
   */
  public webApp(text: string, url: string, options?: BotApi103ButtonOptions): this {
    if (options?.disabled) {
      return this.disabled(text, options);
    }

    this.kb.webApp(text, url);
    this.applyCommonModifiers(options);
    this.currentRichRow().buttons.push({
      text,
      type: 'web_app',
      payload: url,
      style: options?.style,
    });
    return this;
  }

  /**
   * Adds a native `copy_text` button that copies `textToCopy` to clipboard in one tap.
   */
  public copyText(
    text: string,
    textToCopy: string,
    options?: BotApi103ButtonOptions
  ): this {
    if (options?.disabled) {
      return this.disabled(text, options);
    }

    const clipped = textToCopy.slice(0, 256);
    this.kb.copyText(text, clipped);
    this.applyCommonModifiers(options);
    this.currentRichRow().buttons.push({
      text,
      type: 'copy_text',
      payload: clipped,
      style: options?.style,
    });
    return this;
  }

  /**
   * Adds a native `DisabledButton` (`disabled: {}`) that renders as non-interactive in Telegram.
   */
  public disabled(text: string, options?: Omit<BotApi103ButtonOptions, 'disabled'>): this {
    this.kb.disabled(text);
    this.applyCommonModifiers(options);
    this.currentRichRow().buttons.push({
      text,
      type: 'disabled',
      style: options?.style,
      disabled: true,
    });
    return this;
  }

  /**
   * Starts a new button row with optional horizontal alignment (`left`, `center`, `right`).
   */
  public row(align: ButtonAlign = 'center'): this {
    if (this.lastRowLength() > 0) {
      this.kb.row();
      this.richRows.push({ align, buttons: [] });
    } else {
      this.currentRichRow().align = align;
    }
    return this;
  }

  /**
   * Requests clients to show the reply interface when this message is sent.
   * NOTE: Only use with `ctx.reply()`, NEVER with `editMessage*` (Telegram forbids `force_reply` on edits).
   */
  public forceReply(enabled: boolean = true): this {
    this.kb.forceReply(enabled);
    return this;
  }

  /**
   * Appends a compact 3-button pagination row (`⬅️ | page / totalPages | ➡️`) when `totalPages > 1`.
   * Does nothing when `totalPages <= 1`.
   */
  public paginationRow(
    page: number,
    totalPages: number,
    prevCallback: string,
    nextCallback: string
  ): this {
    if (totalPages <= 1) {
      return this;
    }
    if (this.lastRowLength() > 0) {
      this.row('center');
    }
    return this.callback('⬅️', prevCallback, { disabled: page <= 1 })
      .disabled(`${page} / ${totalPages}`)
      .callback('➡️', nextCallback, { disabled: page >= totalPages });
  }

  /**
   * Builds standard `InlineKeyboardMarkup` using grammY's native `InlineKeyboard`.
   */
  public toMarkup(): InlineKeyboardMarkup {
    const nonEmptyRows = this.kb.inline_keyboard.filter((r) => r.length > 0);
    const markup: InlineKeyboardMarkup = {
      inline_keyboard: nonEmptyRows,
    };
    if (this.kb.force_reply) {
      markup.force_reply = true;
    }
    return markup;
  }

  /**
   * Renders `<tg-button-row>` and `<tg-button>` HTML blocks for Rich Messages.
   */
  public toRichHtml(): string {
    const nonEmpty = this.richRows.filter((r) => r.buttons.length > 0);
    return nonEmpty
      .map((row) => {
        const btns = row.buttons
          .map((b) => {
            const attrs: string[] = [];
            if (b.style) {
              attrs.push(`style="${b.style}"`);
            }
            if (b.disabled || b.type === 'disabled') {
              attrs.push('disabled="true"');
            } else if (b.type === 'callback_data' && b.payload) {
              attrs.push('type="callback_data"', `data="${escapeHtml(b.payload)}"`);
            } else if (b.type === 'url' && b.payload) {
              attrs.push('type="url"', `url="${escapeHtml(b.payload)}"`);
            } else if (b.type === 'copy_text' && b.payload) {
              attrs.push('type="copy_text"', `text="${escapeHtml(b.payload)}"`);
            }
            const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
            return `  <tg-button${attrStr}>${escapeHtml(b.text)}</tg-button>`;
          })
          .join('\n');
        return `<tg-button-row align="${row.align}">\n${btns}\n</tg-button-row>`;
      })
      .join('\n');
  }
}
