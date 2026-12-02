import { useCallback, useEffect, useState } from 'react';
import { copyText } from './copyText';

const COPIED_LABEL_MS = 2000;

// コピー成功から2秒だけ isCopied を立てる。連打したときは最後に押してから数える。
// どの方法でもコピーできないときは、手で選んでコピーできるように prompt で出す
export function useCopiedFlag() {
  const [copiedAt, setCopiedAt] = useState(0);
  useEffect(() => {
    if (copiedAt === 0) return;
    const timer = setTimeout(() => setCopiedAt(0), COPIED_LABEL_MS);
    return () => clearTimeout(timer);
  }, [copiedAt]);
  const copy = useCallback(async (text: string, promptTitle: string) => {
    if (await copyText(text)) setCopiedAt(Date.now());
    else window.prompt(promptTitle, text);
  }, []);
  return { isCopied: copiedAt !== 0, copy };
}
