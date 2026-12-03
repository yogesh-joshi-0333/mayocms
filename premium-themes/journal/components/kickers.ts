import { getTerms, type ThemePost } from 'mayocms/theme';

/** First category of each post (by post id), for story kickers. */
export async function kickersFor(posts: ThemePost[]): Promise<Map<string, { name: string; slug: string }>> {
  const map = new Map<string, { name: string; slug: string }>();
  await Promise.all(
    posts.map(async (p) => {
      const [first] = await getTerms('category', { postId: p.id });
      if (first) map.set(p.id, first);
    })
  );
  return map;
}
