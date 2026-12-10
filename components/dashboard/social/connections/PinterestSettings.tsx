"use client";

import { useState, useTransition } from "react";
import { addPinterestBoard, getPinterestBoards, setPinterestBoard } from "@/lib/dashboard/actions/pinterest";
import { buttonStyles, inputClasses } from "@/components/dashboard/ui";

type Board = { id: string; name: string };

/** The board a Pinterest account's Pins go to, and the link they carry. */
export default function PinterestSettings({ accountId, board, link }: { accountId: string; board: string | null; link: string | null }) {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [newName, setNewName] = useState("");
  const [url, setUrl] = useState(link ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const open = () =>
    start(async () => {
      setError(null);
      const res = await getPinterestBoards(accountId);
      if ("error" in res) return setError(res.error);
      setBoards(res.boards);
      setChosen((res.boards.find((b) => b.name === board) ?? res.boards[0])?.id ?? "");
    });

  const add = () =>
    start(async () => {
      setError(null);
      const res = await addPinterestBoard(accountId, newName);
      if ("error" in res) return setError(res.error);
      setBoards((prev) => [...(prev ?? []), res.board]);
      setChosen(res.board.id);
      setNewName("");
    });

  const save = () =>
    start(async () => {
      const picked = boards?.find((b) => b.id === chosen);
      if (!picked) return setError("Choose a board first.");
      setError(null);
      const res = await setPinterestBoard(accountId, picked, url);
      if ("error" in res) return setError(res.error);
      setBoards(null);
    });

  return (
    <div className="mt-2 space-y-2 text-tag">
      {boards === null ? (
        <button type="button" onClick={open} disabled={pending} className="font-medium text-ink-muted underline hover:text-ink cursor-pointer">
          {pending ? "Loading boards…" : board ? "Change board" : "Choose a board"}
        </button>
      ) : (
        <>
          {boards.length > 0 && (
            <select className={inputClasses} value={chosen} onChange={(e) => setChosen(e.target.value)} disabled={pending} aria-label="Pinterest board">
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
          <div className="flex gap-2">
            <input className={inputClasses} placeholder="New board name" aria-label="New board name" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={50} disabled={pending} />
            <button type="button" onClick={add} disabled={pending || !newName.trim()} className={buttonStyles.secondary}>
              Create
            </button>
          </div>
          <input className={inputClasses} placeholder="Link on each Pin (https://…)" aria-label="Link on each Pin" value={url} onChange={(e) => setUrl(e.target.value)} disabled={pending} />
          <button type="button" onClick={save} disabled={pending || !chosen} className={buttonStyles.secondary}>
            {pending ? "Saving…" : "Save"}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
