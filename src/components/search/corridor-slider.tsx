"use client";

import { useI18n } from "@/lib/i18n";

interface CorridorSliderProps {
  corridorKm: number;
  onCorridorKmChange?: (km: number) => void;
  detoursLoading?: boolean;
}

export function CorridorSlider({ corridorKm, onCorridorKmChange, detoursLoading }: CorridorSliderProps) {
  const { t } = useI18n();
  return (
    <>
      <div className="mt-2.5 flex items-center justify-between">
        <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">{t("stations.corridor")}</span>
        <span className="text-[11px] font-semibold text-gray-700 dark:text-gray-200">{corridorKm} km</span>
      </div>
      <input
        type="range"
        min={1}
        max={25}
        step={1}
        aria-label={t("stations.corridor")}
        value={corridorKm}
        disabled={detoursLoading}
        onChange={(e) => onCorridorKmChange?.(parseInt(e.target.value))}
        className={`mt-0.5 h-6 w-full touch-none appearance-none bg-transparent accent-emerald-500 [&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-gray-200 dark:[&::-webkit-slider-runnable-track]:bg-white/10 [&::-moz-range-track]:h-1.5 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-gray-200 dark:[&::-moz-range-track]:bg-white/10 [&::-webkit-slider-thumb]:-mt-[7px] [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-emerald-500 [&::-webkit-slider-thumb]:shadow-sm sm:[&::-webkit-slider-thumb]:-mt-1 sm:[&::-webkit-slider-thumb]:h-3.5 sm:[&::-webkit-slider-thumb]:w-3.5 ${detoursLoading ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`}
      />
    </>
  );
}
