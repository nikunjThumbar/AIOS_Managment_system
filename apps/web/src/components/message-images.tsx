import { Download } from "lucide-react";
import { attachmentUrl } from "@/lib/images";

/** Images on a chat message: thumbnails that open full size, with a download link. */
export function MessageImages({ ids, generated }: { ids: string[]; generated?: boolean }) {
  if (!ids.length) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {ids.map((id) => (
        <figure key={id} className="group relative">
          <a href={attachmentUrl(id)} target="_blank" rel="noopener noreferrer" title="Open full size">
            {/* eslint-disable-next-line @next/next/no-img-element -- served by the API with auth cookies; next/image would proxy it */}
            <img src={attachmentUrl(id)} alt={generated ? "Image created by the agent" : "Image you sent"}
              className={`rounded-lg border border-black/10 object-cover ${generated ? "max-h-80 max-w-full" : "max-h-40 max-w-60"}`} />
          </a>
          {generated && (
            <a href={attachmentUrl(id)} download className="absolute top-2 right-2 rounded-md bg-black/60 p-1.5 text-white opacity-0 group-hover:opacity-100" aria-label="Download image">
              <Download size={14} />
            </a>
          )}
        </figure>
      ))}
    </div>
  );
}
