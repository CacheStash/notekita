import React, { useState, useEffect, useRef } from 'react';
import { Note, NoteSection } from '../types';
import { supabase } from '../services/supabase';
import {
  createSection,
  parseSections,
  sectionsToPlainText,
  serializeSections,
  smartSplitSections,
} from '../services/sections';

interface NoteEditorProps {
  note?: Note | null;
  onSave: (note: Omit<Note, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }) => void;
  onClose: () => void;
  categories?: { id: string; name: string }[];
  onCategoriesChange?: () => void;
}

const AutoResizeTextarea: React.FC<{ 
  value: string; 
  onChange: (val: string) => void; 
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  placeholder?: string;
  innerRef?: (el: HTMLTextAreaElement | null) => void;
  className?: string;
}> = React.memo(({ value, onChange, onKeyDown, placeholder, innerRef, className }) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }
  };

  // Gunakan useLayoutEffect agar perubahan tinggi sinkron dengan render (mencegah teks terpotong visual)
  React.useLayoutEffect(() => {
    adjustHeight();
  }, [value]);

  return (
    <textarea
      ref={(el) => {
        textareaRef.current = el;
        if (innerRef) innerRef(el);
      }}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      rows={1}
      className={className || "w-full bg-transparent resize-none overflow-hidden focus:outline-none text-stone-900 dark:text-zinc-100 text-sm leading-relaxed py-1"}
    />
  );
});

// Helper deduplikasi kategori berdasarkan nama
const dedupeCategories = (list: { id?: string; name: string }[]) => {
  const seen = new Set<string>();
  const unique: { id: string; name: string }[] = [];
  const duplicateIds: string[] = [];

  for (const item of list) {
    const rawName = item?.name ? String(item.name).trim() : '';
    if (!rawName) continue;
    const lower = rawName.toLowerCase();
    if (seen.has(lower)) {
      if (item.id) duplicateIds.push(item.id);
    } else {
      seen.add(lower);
      unique.push({ id: item.id || rawName, name: rawName });
    }
  }

  return { unique, duplicateIds };
};

export const NoteEditor: React.FC<NoteEditorProps> = ({
  note,
  onSave,
  onClose,
  categories = [],
  onCategoriesChange,
}) => {
  const [title, setTitle] = useState(note?.title || '');
  const [blocks, setBlocks] = useState<string[]>(['']);
  const [isMultiSection, setIsMultiSection] = useState(false);
  const [sections, setSections] = useState<NoteSection[]>([createSection('Section 1', '')]);
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [copiedSectionId, setCopiedSectionId] = useState<string | null>(null);
  const [showSmartSplit, setShowSmartSplit] = useState(false);
  const [smartSplitInput, setSmartSplitInput] = useState('');
  const [category, setCategory] = useState<string>(note?.category || 'General');
  const [isPrivate, setIsPrivate] = useState(note?.isPrivate || false);
  
  const [availableCategories, setAvailableCategories] = useState<{ id: string; name: string }[]>(
    () => dedupeCategories(categories).unique
  );
  const [isManaging, setIsManaging] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  
  const textareaRefs = useRef<(HTMLTextAreaElement | null)[]>([]);

  const updateBlock = React.useCallback((index: number, newValue: string) => {
    setBlocks(prev => {
      const newBlocks = [...prev];
      newBlocks[index] = newValue;
      return newBlocks;
    });
  }, []);

  const handleKeyDown = React.useCallback((index: number, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const target = e.currentTarget;
    const value = target.value;
    const cursorPos = target.selectionStart;

    if (e.key === 'Enter' && !e.shiftKey) {
      if (value.endsWith('\n') && cursorPos === value.length) {
        e.preventDefault();
        const cleanedBlock = value.replace(/\n$/, '');
        setBlocks(prev => {
          const newBlocks = [...prev];
          newBlocks[index] = cleanedBlock;
          newBlocks.splice(index + 1, 0, '');
          return newBlocks;
        });
        setTimeout(() => textareaRefs.current[index + 1]?.focus(), 0);
      }
    }

    if (e.key === 'Backspace' && cursorPos === 0 && index > 0) {
      e.preventDefault();
      setBlocks(prev => {
        const newBlocks = [...prev];
        const currentContent = newBlocks[index];
        const prevContent = newBlocks[index - 1];
        newBlocks[index - 1] = prevContent + currentContent;
        newBlocks.splice(index, 1);
        
        setTimeout(() => {
          const prevEl = textareaRefs.current[index - 1];
          if (prevEl) {
            prevEl.focus();
            prevEl.setSelectionRange(prevContent.length, prevContent.length);
          }
        }, 0);
        return newBlocks;
      });
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    const fetchCats = async () => {
      try {
        const { data: { user: authUser } } = await supabase.auth.getUser();
        if (!isMounted) return;

        if (authUser) {
          const { data } = await supabase
            .from('notekita_categories')
            .select('id, name')
            .eq('user_id', authUser.id)
            .order('name');

          if (!isMounted) return;

          if (data && data.length > 0) {
            const { unique, duplicateIds } = dedupeCategories(data);
            setAvailableCategories(unique);

            // Bersihkan duplikat baris dari database Supabase secara background
            if (duplicateIds.length > 0) {
              supabase
                .from('notekita_categories')
                .delete()
                .in('id', duplicateIds)
                .then(() => onCategoriesChange?.());
            }
          } else if (categories.length > 0) {
            setAvailableCategories(dedupeCategories(categories).unique);
          }
        } else if (categories.length > 0) {
          setAvailableCategories(dedupeCategories(categories).unique);
        }
      } catch (err) {
        console.error('Error fetching categories:', err);
      }
    };

    fetchCats();

    if (note) {
      setTitle(note.title);
      const parsedSections = parseSections(note.content);
      if (parsedSections && parsedSections.length > 0) {
        setIsMultiSection(true);
        setSections(parsedSections);
        setBlocks(['']);
      } else {
        setIsMultiSection(false);
        setSections([createSection('Section 1', '')]);
        // Membagi konten berdasarkan double newline tanpa menghapus baris kosong (Agar Full Text)
        const initialBlocks = note.content ? note.content.split(/\n\n/) : [''];
        setBlocks(initialBlocks.length > 0 ? initialBlocks : ['']);
      }
      setCollapsedIds({});
      setShowSmartSplit(false);
      setSmartSplitInput('');
      const cat = note.category || 'General';
      setCategory(cat);
      const isPass = cat.toLowerCase() === 'password' || cat.toLowerCase() === 'pass';
      setIsPrivate(note.isPrivate || isPass);
    } else {
      setTitle('');
      setIsMultiSection(false);
      setSections([createSection('Section 1', '')]);
      setBlocks(['']);
      setCollapsedIds({});
      setShowSmartSplit(false);
      setSmartSplitInput('');
      setCategory('General');
      setIsPrivate(false);
    }

    return () => {
      isMounted = false;
    };
  }, [note, categories]);

  const addCategory = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;

    // Cegah duplikasi nama kategori
    if (availableCategories.some(c => c.name.toLowerCase() === trimmed.toLowerCase())) {
      setNewCatName('');
      return;
    }

    const { data: { user: authUser } } = await supabase.auth.getUser();
    if (authUser) {
      const { data, error } = await supabase
        .from('notekita_categories')
        .insert([{ user_id: authUser.id, name: trimmed }])
        .select()
        .single();

      if (!error && data) {
        setAvailableCategories(prev => dedupeCategories([...prev, data]).unique);
        setNewCatName('');
        onCategoriesChange?.();
      }
    }
  };

  const deleteCategory = async (id: string, name: string) => {
    if (!window.confirm(`Hapus kategori "${name}"?`)) return;

    const { data: { user: authUser } } = await supabase.auth.getUser();
    if (authUser) {
      await supabase
        .from('notekita_categories')
        .delete()
        .eq('user_id', authUser.id)
        .ilike('name', name);
    } else {
      await supabase.from('notekita_categories').delete().eq('id', id);
    }

    setAvailableCategories(prev => prev.filter(c => c.name.toLowerCase() !== name.toLowerCase()));
    if (category.toLowerCase() === name.toLowerCase()) {
      setCategory('General');
    }
    onCategoriesChange?.();
  };

  const handleToggleMultiSection = () => {
    if (!isMultiSection) {
      const currentText = blocks.join('\n\n');
      const nextSections = currentText.trim()
        ? [createSection('Section 1', currentText)]
        : [createSection('Section 1', ''), createSection('Section 2', '')];
      setSections(nextSections);
      setIsMultiSection(true);
      setCollapsedIds({});
    } else {
      const nonEmptyCount = sections.filter(s => s.content.trim().length > 0).length;
      if (nonEmptyCount > 1 && !window.confirm('Convert all sections back into a single plain note?')) {
        return;
      }
      const merged = sectionsToPlainText(sections);
      setBlocks(merged ? merged.split(/\n\n/) : ['']);
      setIsMultiSection(false);
      setShowSmartSplit(false);
    }
  };

  const handleAddSection = () => {
    const newSec = createSection(`Section ${sections.length + 1}`, '');
    setSections(prev => [...prev, newSec]);
    setCollapsedIds(prev => ({ ...prev, [newSec.id]: false }));
  };

  const handleUpdateSection = (id: string, patch: Partial<Pick<NoteSection, 'label' | 'content'>>) => {
    setSections(prev => prev.map(sec => (sec.id === id ? { ...sec, ...patch } : sec)));
  };

  const handleDeleteSection = (id: string) => {
    if (sections.length <= 1) {
      handleUpdateSection(id, { label: 'Section 1', content: '' });
      return;
    }
    setSections(prev => prev.filter(sec => sec.id !== id));
  };

  const handleMoveSection = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= sections.length) return;
    setSections(prev => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const handleCopySection = (sec: NoteSection) => {
    navigator.clipboard.writeText(sec.content);
    setCopiedSectionId(sec.id);
    setTimeout(() => {
      setCopiedSectionId(curr => (curr === sec.id ? null : curr));
    }, 1500);
  };

  const handleToggleCollapse = (id: string) => {
    setCollapsedIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCollapseAll = (collapsed: boolean) => {
    const next: Record<string, boolean> = {};
    for (const sec of sections) next[sec.id] = collapsed;
    setCollapsedIds(next);
  };

  const handleApplySmartSplit = (mode: 'replace' | 'append') => {
    if (!smartSplitInput.trim()) return;
    const split = smartSplitSections(smartSplitInput);
    if (mode === 'replace') {
      setSections(split);
      setCollapsedIds({});
    } else {
      const hasOnlyEmpty = sections.length === 1 && !sections[0].content.trim();
      setSections(prev => (hasOnlyEmpty ? split : [...prev, ...split]));
    }
    setSmartSplitInput('');
    setShowSmartSplit(false);
  };

  const hasAnyContent = isMultiSection
    ? sections.some(s => s.content.trim().length > 0 || s.label.trim().length > 0)
    : blocks.some(b => b.trim().length > 0);

  const handleClearContent = () => {
    if (!hasAnyContent) return;

    if (window.confirm('Clear all note content?')) {
      if (isMultiSection) {
        setSections([createSection('Section 1', '')]);
        setCollapsedIds({});
      } else {
        setBlocks(['']);
        setTimeout(() => {
          textareaRefs.current[0]?.focus();
        }, 50);
      }
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const finalContent = isMultiSection
      ? serializeSections(sections)
      : blocks.join('\n\n');
    const isPass = category.toLowerCase() === 'password' || category.toLowerCase() === 'pass';
    const finalIsPrivate = isPrivate || isPass;
    onSave({ id: note?.id, title, content: finalContent, category, isPrivate: finalIsPrivate });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-900/40 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white dark:bg-zinc-900 w-full max-w-2xl rounded-2xl shadow-2xl border border-stone-200 dark:border-zinc-800 overflow-hidden flex flex-col max-h-[90vh]">
        <form onSubmit={handleSave} className="p-5 sm:p-8 flex flex-col h-full overflow-hidden min-w-0">
          <div className="flex justify-between items-center gap-2 mb-6 shrink-0">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0">
              <h2 className="text-xl font-serif font-semibold italic dark:text-white">
                {note ? 'Sunting' : 'Baru'}
              </h2>
              <button
                type="button"
                onClick={handleToggleMultiSection}
                title={isMultiSection ? 'Switch to single note editor' : 'Split this note into copyable sections'}
                className={`inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold border transition-colors duration-150 ${
                  isMultiSection
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-stone-50 hover:bg-indigo-50 text-stone-600 hover:text-indigo-600 border-stone-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-300'
                }`}
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.75} stroke="currentColor" className="w-3.5 h-3.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25H12" />
                </svg>
                <span>{isMultiSection ? 'Sections On' : 'Multi-Section'}</span>
              </button>
              {hasAnyContent && (
                <button 
                  type="button" 
                  onClick={handleClearContent}
                  title="Clear all note content"
                  className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold text-rose-500 hover:text-white bg-rose-50 hover:bg-rose-500 dark:bg-rose-950/40 dark:hover:bg-rose-600 border border-rose-200 dark:border-rose-900/60 transition-colors duration-150 shadow-sm"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.75} stroke="currentColor" className="w-3.5 h-3.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                  </svg>
                  <span>Clear Text</span>
                </button>
              )}
            </div>
            <button 
              type="button" 
              onClick={onClose} 
              className="p-2 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded-full transition-colors text-stone-400"
            >
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* pb-40 memastikan block terakhir bisa di-scroll sampai ke atas modal */}
          <div className="flex-1 overflow-y-auto overflow-x-hidden min-w-0 pr-1 sm:pr-2 custom-scrollbar space-y-6 pb-40">
            <input 
              type="text" 
              placeholder="Judul Catatan..." 
              value={title} 
              onChange={(e) => setTitle(e.target.value)} 
              className="w-full bg-transparent text-2xl font-semibold focus:outline-none dark:text-white border-b border-transparent focus:border-indigo-500 py-2" 
            />
            {!isMultiSection ? (
              <div className="space-y-4">
                {blocks.map((block, index) => (
                  <React.Fragment key={index}>
                    <AutoResizeTextarea 
                      innerRef={(el) => { textareaRefs.current[index] = el; }} 
                      value={block} 
                      onChange={(val) => updateBlock(index, val)} 
                      onKeyDown={(e) => handleKeyDown(index, e)} 
                      placeholder={index === 0 ? "Mulai menulis tanpa batas karakter..." : ""} 
                    />
                    {index < blocks.length - 1 && block.trim() !== '' && (
                      <div className="relative py-2 flex items-center justify-center select-none pointer-events-none">
                        <div className="w-full border-t border-dashed border-stone-100 dark:border-zinc-800" />
                        <span className="absolute px-2 bg-white dark:bg-zinc-900 text-[8px] font-semibold text-stone-300 dark:text-zinc-700 uppercase tracking-[0.3em]">Break</span>
                      </div>
                    )}
                  </React.Fragment>
                ))}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400 dark:text-zinc-500 tabular-nums">
                    {sections.length} {sections.length === 1 ? 'Section' : 'Sections'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowSmartSplit(prev => !prev)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                        showSmartSplit
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-stone-50 text-stone-600 border-stone-200 hover:border-indigo-300 hover:text-indigo-600 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700 dark:hover:border-indigo-500/60 dark:hover:text-indigo-300'
                      }`}
                    >
                      Paste & Split
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCollapseAll(false)}
                      className="px-2 py-1 rounded-lg text-[11px] font-medium text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                    >
                      Expand
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCollapseAll(true)}
                      className="px-2 py-1 rounded-lg text-[11px] font-medium text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                    >
                      Collapse
                    </button>
                  </div>
                </div>

                {showSmartSplit && (
                  <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900/60 space-y-2.5">
                    <p className="text-[11px] text-indigo-800 dark:text-indigo-200 leading-snug">
                      Paste a long text containing headings like <code className="font-mono text-[10px] px-1 py-0.5 rounded bg-white/80 dark:bg-zinc-900/80">Image 1</code>, <code className="font-mono text-[10px] px-1 py-0.5 rounded bg-white/80 dark:bg-zinc-900/80">Section 2:</code>, or <code className="font-mono text-[10px] px-1 py-0.5 rounded bg-white/80 dark:bg-zinc-900/80">---</code> separators.
                    </p>
                    <textarea
                      value={smartSplitInput}
                      onChange={(e) => setSmartSplitInput(e.target.value)}
                      placeholder="Paste multi-prompt text here..."
                      rows={5}
                      className="w-full rounded-lg bg-white dark:bg-zinc-900 border border-indigo-200 dark:border-indigo-900/70 p-2.5 text-xs text-stone-800 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 resize-y"
                    />
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowSmartSplit(false)}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium text-stone-600 dark:text-zinc-400 hover:bg-stone-200/60 dark:hover:bg-zinc-800 transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplySmartSplit('append')}
                        disabled={!smartSplitInput.trim()}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 disabled:opacity-40 transition-colors"
                      >
                        Append Sections
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplySmartSplit('replace')}
                        disabled={!smartSplitInput.trim()}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 transition-colors"
                      >
                        Replace All
                      </button>
                    </div>
                  </div>
                )}

                {sections.map((sec, index) => {
                  const isCollapsed = !!collapsedIds[sec.id];
                  const isCopied = copiedSectionId === sec.id;
                  return (
                    <div
                      key={sec.id}
                      className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50/50 dark:bg-zinc-950/40 overflow-hidden transition-colors focus-within:border-indigo-400 dark:focus-within:border-indigo-500/70"
                    >
                      <div className="flex items-center gap-1.5 px-2.5 py-2 bg-stone-100/80 dark:bg-zinc-800/70 border-b border-stone-200/70 dark:border-zinc-800">
                        <button
                          type="button"
                          onClick={() => handleToggleCollapse(sec.id)}
                          title={isCollapsed ? 'Expand section' : 'Collapse section'}
                          className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 rounded transition-colors shrink-0"
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            fill="none"
                            viewBox="0 0 24 24"
                            strokeWidth={2}
                            stroke="currentColor"
                            className={`w-3.5 h-3.5 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                          >
                            <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                          </svg>
                        </button>
                        <span className="text-[10px] font-bold tabular-nums text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200/70 dark:border-indigo-900/60 px-1.5 py-0.5 rounded shrink-0">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <input
                          type="text"
                          value={sec.label}
                          onChange={(e) => handleUpdateSection(sec.id, { label: e.target.value })}
                          placeholder={`Section ${index + 1} label...`}
                          className="flex-1 min-w-0 bg-transparent text-xs font-semibold text-stone-800 dark:text-zinc-100 focus:outline-none px-1 py-0.5 placeholder:text-stone-400 dark:placeholder:text-zinc-500"
                        />
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopySection(sec)}
                            title="Copy this section"
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold transition-colors ${
                              isCopied
                                ? 'bg-emerald-500 text-white'
                                : 'text-stone-600 dark:text-zinc-300 hover:bg-emerald-50 hover:text-emerald-600 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-400'
                            }`}
                          >
                            {isCopied ? (
                              <span>Copied</span>
                            ) : (
                              <>
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.75} stroke="currentColor" className="w-3 h-3">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 0 0-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75" />
                                </svg>
                                <span className="hidden sm:inline">Copy</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveSection(index, -1)}
                            disabled={index === 0}
                            title="Move up"
                            className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 disabled:opacity-25 rounded transition-colors"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-3.5 h-3.5">
                              <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 15.75 7.5-7.5 7.5 7.5" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveSection(index, 1)}
                            disabled={index === sections.length - 1}
                            title="Move down"
                            className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 disabled:opacity-25 rounded transition-colors"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-3.5 h-3.5">
                              <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSection(sec.id)}
                            title="Delete section"
                            className="p-1 text-stone-400 hover:text-rose-500 rounded transition-colors"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.75} stroke="currentColor" className="w-3.5 h-3.5">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      </div>
                      {!isCollapsed && (
                        <div className="px-3 py-2 bg-white dark:bg-zinc-900">
                          <AutoResizeTextarea
                            value={sec.content}
                            onChange={(val) => handleUpdateSection(sec.id, { content: val })}
                            placeholder="Write or paste this section prompt..."
                            className="w-full bg-transparent resize-none overflow-hidden focus:outline-none text-stone-800 dark:text-zinc-100 text-xs sm:text-sm leading-relaxed py-1 font-mono"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={handleAddSection}
                  className="w-full py-2.5 rounded-xl border border-dashed border-stone-300 dark:border-zinc-700 text-xs font-semibold text-stone-500 dark:text-zinc-400 hover:border-indigo-400 hover:text-indigo-600 dark:hover:border-indigo-500/70 dark:hover:text-indigo-300 hover:bg-indigo-50/40 dark:hover:bg-indigo-950/20 transition-colors flex items-center justify-center gap-1.5"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-3.5 h-3.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                  </svg>
                  <span>Add Section</span>
                </button>
              </div>
            )}
          </div>

          <div className="mt-6 space-y-4 shrink-0 bg-white dark:bg-zinc-900 pt-4 border-t border-stone-100 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              {availableCategories.map((cat) => (
                <div key={cat.id} className="group relative">
                  <button 
                    type="button" 
                    onClick={() => {
                      setCategory(cat.name);
                      const isPass = cat.name.toLowerCase() === 'password' || cat.name.toLowerCase() === 'pass';
                      if (isPass) {
                        setIsPrivate(true);
                      }
                    }} 
                    className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors border ${
                      category.toLowerCase() === cat.name.toLowerCase() 
                        ? 'bg-indigo-600 text-white border-indigo-600' 
                        : 'bg-stone-50 text-stone-500 border-stone-100 dark:bg-zinc-800 dark:border-zinc-700'
                    }`}
                  >
                    {cat.name}
                  </button>
                  {isManaging && (
                    <button 
                      type="button" 
                      onClick={() => deleteCategory(cat.id, cat.name)} 
                      className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full w-4 h-4 flex items-center justify-center text-[10px] shadow-lg hover:scale-110"
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
              <button 
                type="button" 
                onClick={() => setIsManaging(!isManaging)} 
                className="px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-tighter bg-stone-100 dark:bg-zinc-800 text-stone-400 hover:text-indigo-500 transition-colors"
              >
                {isManaging ? 'Done' : 'Manage'}
              </button>
            </div>
            
            {isManaging && (
              <div className="flex items-center space-x-2 animate-in slide-in-from-bottom-2 duration-200">
                <input 
                  type="text" 
                  value={newCatName} 
                  onChange={(e) => setNewCatName(e.target.value)} 
                  placeholder="New category name..." 
                  className="flex-1 min-w-0 bg-stone-50 dark:bg-zinc-800 border border-stone-100 dark:border-zinc-700 rounded-xl px-4 py-2 text-xs focus:outline-none dark:text-white" 
                />
                <button 
                  type="button" 
                  onClick={addCategory} 
                  className="bg-indigo-600 text-white px-4 py-2 rounded-xl text-xs font-semibold"
                >
                  Add
                </button>
              </div>
            )}

            <button 
              type="submit" 
              className="w-full bg-stone-900 dark:bg-zinc-100 dark:text-zinc-900 text-white py-4 rounded-2xl font-semibold hover:opacity-90 shadow-xl transition-colors"
            >
              Simpan Catatan
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
