export interface WorkItem {
  title: string;
  summary: string;
  meta: string;
  href: string;
  image: { src: string; alt: string } | null;
  members?: boolean;
}
