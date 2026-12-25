import { useRef, type FormEvent } from 'react';
import type { Me } from '../../shared/api.ts';
import { api, queries, useAction } from './api.ts';
import { Avatar, Icon } from './ui.tsx';

/** Crops a picture to a centred square and shrinks it, which also drops any location data. */
async function squareJpeg(file: File, size = 400): Promise<Blob> {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error('That picture could not be read. Try a JPEG or PNG.');
  }
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, size, size);
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
  image.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('That picture could not be read.'))), 'image/jpeg', 0.88));
}

export function ProfileForm({ me, submitLabel, onSaved }: { me: Me; submitLabel: string; onSaved?: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [run, busy] = useAction();
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get('name');
    void run(async () => { queries.setQueryData(['me'], await api<Me>('PATCH', '/me', { name })); }).then((ok) => ok && onSaved?.());
  };
  const picture = (action: () => Promise<Me>) => run(async () => { queries.setQueryData(['me'], await action()); });
  return (
    <form className="stack" onSubmit={save}>
      <div className="picture-row">
        <Avatar person={me} size={80} />
        <div className="stack tight">
          <button type="button" className="button" disabled={busy} onClick={() => file.current?.click()}><Icon name="camera" />{me.avatar ? 'Change picture' : 'Add a picture'}</button>
          {me.avatar && <button type="button" className="link-button" disabled={busy} onClick={() => picture(() => api<Me>('DELETE', '/me/avatar'))}>Remove picture</button>}
        </div>
        <input
          ref={file} type="file" accept="image/*" hidden aria-label="Profile picture"
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (chosen) void picture(async () => api<Me>('PUT', '/me/avatar', await squareJpeg(chosen)));
          }}
        />
      </div>
      <label className="field"><span>Name</span><input name="name" required maxLength={40} defaultValue={me.name} autoComplete="name" /></label>
      <button className="button primary" disabled={busy}>{submitLabel}</button>
    </form>
  );
}
