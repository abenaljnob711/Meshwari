CREATE OR REPLACE FUNCTION public.mesh_reject_financial_history_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Financial history is immutable; post a compensating entry instead'
    USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER mesh_trip_financial_ledger_immutable
BEFORE UPDATE OR DELETE ON public.mesh_trip_financial_ledger
FOR EACH ROW EXECUTE FUNCTION public.mesh_reject_financial_history_mutation();
CREATE TRIGGER mesh_driver_wallet_transactions_immutable
BEFORE UPDATE OR DELETE ON public.mesh_driver_wallet_transactions
FOR EACH ROW EXECUTE FUNCTION public.mesh_reject_financial_history_mutation();
CREATE TRIGGER mesh_passenger_wallet_transactions_immutable
BEFORE UPDATE OR DELETE ON public.mesh_passenger_wallet_transactions
FOR EACH ROW EXECUTE FUNCTION public.mesh_reject_financial_history_mutation();
REVOKE ALL ON FUNCTION public.mesh_reject_financial_history_mutation() FROM PUBLIC, anon, authenticated;