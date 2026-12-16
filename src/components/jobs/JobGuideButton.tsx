"use client";

import { useRef, useState } from "react";
import { CirclePlay, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { JobWalkthrough } from "./JobWalkthrough";
import styles from "./JobWalkthrough.module.css";

export function JobGuideButton() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button type="button" variant="secondary" aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}>
        <CirclePlay size={18} strokeWidth={1.6} aria-hidden /> How jobs work
      </Button>
      <dialog ref={dialog} className={styles.dialog} aria-label="How jobs work"
        onClose={() => setOpen(false)}
        onClick={event => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}>
        <div className={styles.dialogBody}>
          <button type="button" className={styles.close} aria-label="Close guide" onClick={() => dialog.current?.close()}>
            <X size={20} aria-hidden />
          </button>
          {open && <JobWalkthrough inDialog />}
        </div>
      </dialog>
    </>
  );
}
