import { Image as ImageIcon } from 'lucide-react';
import { MediaManager } from '../components/MediaLibraryModal';
import type { SiteBrandingSettings } from '../types';
import { searchParamFromUrl } from '../command-palette';

interface MediaLibraryViewProps {
  settings: SiteBrandingSettings;
}

export function MediaLibraryView({ settings }: MediaLibraryViewProps) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <ImageIcon className="w-6 h-6 text-blue-400" /> Media Library
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Upload images and documents. Images are automatically optimized into responsive WebP variants.
        </p>
      </div>
      {/* A command palette link lands here with ?search=<file name>. */}
      <MediaManager settings={settings} initialSearch={searchParamFromUrl(window.location.search)} />
    </div>
  );
}
