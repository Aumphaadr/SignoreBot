import { useState } from "react";
import Icon from "../Icon";

type SortOptions<K extends string> = readonly (readonly [K, string])[];
type SortField<K extends string> = { options: SortOptions<K>; value: K; onChange: (value: K) => void };

export function useListSort<K extends string>(storageKey: string, options: SortOptions<K>): SortField<K> {
  const [value, setValue] = useState<K>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return options.find(([key]) => key === saved)?.[0] ?? options[0][0];
    } catch {
      return options[0][0];
    }
  });
  const onChange = (next: K) => {
    setValue(next);
    try { localStorage.setItem(storageKey, next); } catch { /* Выбор действует до закрытия вкладки. */ }
  };
  return { options, value, onChange };
}

export default function ListSort<K extends string>({ options, value, onChange }: SortField<K>) {
  return (
    <label className="list-sort">
      <Icon name="arrow-up-down" /> Сортировка
      <select value={value} onChange={(e) => onChange(e.target.value as K)}>
        {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
  );
}
