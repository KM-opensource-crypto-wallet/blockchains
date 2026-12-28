// Stable fallback: a fresh []/{} per call makes useSelector warn and rerender.
// Read-only - shared by every caller.
const EMPTY_ARRAY = [];

export const getTransferData = state => state.currentTransfer.transferData;
export const getTransferDataLoading = state =>
  state.currentTransfer.transferData?.isLoading;
export const getTransferDataRefreshing = state =>
  state.currentTransfer?.transferData?.isRefreshing;
export const getTransferDataSubmitting = state =>
  state.currentTransfer?.transferData?.isSubmitting;

// A payment, a Speed up or a Cancel is being sent.
export const isPaymentRunning = state =>
  !!(
    state.currentTransfer?.transferData?.isSubmitting ||
    state.currentTransfer?.pendingTransferData?.isSubmitting ||
    state.currentTransfer?.updateTransactionData?.isSubmitting
  );

export const getTransferDataEstimateFee = state =>
  state.currentTransfer?.transferData?.transactionFee;

export const getTransferDataFeesOptions = state =>
  state.currentTransfer?.transferData?.feesOptions || EMPTY_ARRAY;
export const getTransferDataFeeSuccess = state =>
  state.currentTransfer?.transferData?.success;
export const getTransferDataCustomError = state =>
  state.currentTransfer?.transferData?.customError;

export const getPendingTransferData = state =>
  state.currentTransfer.pendingTransferData;

export const getUpdateTransactionData = state =>
  state.currentTransfer.updateTransactionData;
