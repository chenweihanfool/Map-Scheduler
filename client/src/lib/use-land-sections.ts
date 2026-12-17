import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { applyCustomSections, ALL_LAND_SECTIONS, type CustomLandSection, type LandSection } from "@shared/land-sections";

export type LandSectionsResponse = { builtIn: LandSection[]; custom: (CustomLandSection & { createdAt?: string | null })[] };

// v2.41.0 段資料管理：讀取手動新增的地段，合併進共用的地段清單（選單、報表、座標查詢都用同一份）。
// 回傳目前的完整清單；資料一變，用到這個 hook 的畫面會重新繪製
export function useLandSections() {
  const { data } = useQuery<LandSectionsResponse>({ queryKey: ["/api/land-sections"], staleTime: 5 * 60e3 });
  return useMemo(() => {
    if (data) applyCustomSections(data.custom ?? []);
    return { all: [...ALL_LAND_SECTIONS], data };
  }, [data]);
}
