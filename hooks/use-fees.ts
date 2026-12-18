"use client";

import { useEffect, useState } from 'react';
import { ApiService } from '@/lib/api';

export interface Fees {
  commissionPercent: number;
  withdrawalFeePercent: number;
}

const DEFAULT_FEES: Fees = { commissionPercent: 20, withdrawalFeePercent: 5 };

export function useFees(): Fees {
  const [fees, setFees] = useState<Fees>(DEFAULT_FEES);
  useEffect(() => {
    ApiService.request<Fees>('/fees')
      .then((f) => setFees({ commissionPercent: Number(f.commissionPercent), withdrawalFeePercent: Number(f.withdrawalFeePercent) }))
      .catch(() => {});
  }, []);
  return fees;
}
