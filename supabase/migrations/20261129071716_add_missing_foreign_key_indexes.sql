CREATE INDEX IF NOT EXISTS mesh_pretrip_chat_messages_sender_id_idx
  ON public.mesh_pretrip_chat_messages (sender_id);

CREATE INDEX IF NOT EXISTS mesh_pretrip_chats_converted_trip_id_idx
  ON public.mesh_pretrip_chats (converted_trip_id);

CREATE INDEX IF NOT EXISTS mesh_trip_messages_sender_id_idx
  ON public.mesh_trip_messages (sender_id);

CREATE INDEX IF NOT EXISTS mesh_trips_passenger_id_idx
  ON public.mesh_trips (passenger_id);

CREATE INDEX IF NOT EXISTS transactions_log_passenger_id_idx
  ON public.transactions_log (passenger_id);