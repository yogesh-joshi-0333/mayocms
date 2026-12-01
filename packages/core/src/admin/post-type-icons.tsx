/**
 * Icons a post type can use in the admin sidebar. The name is stored in custom_post_types.icon;
 * unknown names fall back to the document icon.
 */
import {
  Award,
  BookOpen,
  Briefcase,
  Calendar,
  FileText,
  Home,
  Image,
  MapPin,
  Music,
  Newspaper,
  ShoppingBag,
  Star,
  Tag,
  Users,
  Video,
  type LucideIcon,
} from 'lucide-react';

export const POST_TYPE_ICONS: Array<{ name: string; label: string; Icon: LucideIcon }> = [
  { name: 'file-text', label: 'Document', Icon: FileText },
  { name: 'newspaper', label: 'News', Icon: Newspaper },
  { name: 'shopping-bag', label: 'Product', Icon: ShoppingBag },
  { name: 'briefcase', label: 'Work', Icon: Briefcase },
  { name: 'calendar', label: 'Event', Icon: Calendar },
  { name: 'users', label: 'People', Icon: Users },
  { name: 'image', label: 'Gallery', Icon: Image },
  { name: 'book-open', label: 'Book', Icon: BookOpen },
  { name: 'star', label: 'Review', Icon: Star },
  { name: 'map-pin', label: 'Place', Icon: MapPin },
  { name: 'home', label: 'Property', Icon: Home },
  { name: 'music', label: 'Music', Icon: Music },
  { name: 'video', label: 'Video', Icon: Video },
  { name: 'tag', label: 'Offer', Icon: Tag },
  { name: 'award', label: 'Award', Icon: Award },
];

export function postTypeIcon(name: string | null | undefined): LucideIcon {
  return POST_TYPE_ICONS.find((i) => i.name === name)?.Icon ?? FileText;
}

/** Radio-style icon chooser (keyboard: Tab to a button, Enter/Space to pick). */
export function IconPicker({ value, onChange, idPrefix }: { value: string; onChange: (name: string) => void; idPrefix: string }) {
  return (
    <fieldset>
      <legend id={`${idPrefix}-legend`} className="block text-xs font-medium text-slate-300 mb-1">
        Menu icon
      </legend>
      <div className="flex flex-wrap gap-1.5">
        {POST_TYPE_ICONS.map(({ name, label, Icon }) => (
          <button
            key={name}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={value === name}
            onClick={() => onChange(name)}
            className={`w-9 h-9 rounded flex items-center justify-center border ${
              value === name ? 'border-slate-100 bg-slate-800 text-slate-50' : 'border-slate-800 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Icon className="w-4 h-4" aria-hidden="true" />
          </button>
        ))}
      </div>
    </fieldset>
  );
}
