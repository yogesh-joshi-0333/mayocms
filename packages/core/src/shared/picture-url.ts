/** Whether an address is a picture a browser can show, by its ending. */
export const isPictureUrl = (url: unknown): url is string => typeof url === 'string' && /\.(?:avif|gif|jpe?g|png|svg|webp)(?:[?#]|$)/i.test(url);
