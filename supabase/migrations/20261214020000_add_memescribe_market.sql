-- MemeScribe's market (MemeScribeMarket, from Floored's marketplace list). Its site is offline, but
-- its contract still holds deposits; the closed-markets banner withdraws them. Listed here so an
-- item it holds shows under its depositor, like the other markets' escrow.

INSERT INTO public.escrow_contracts (address, venue) VALUES
  ('0x0e720b468737664ec57bb545f798f71bc57605c1', 'memescribe-market')
ON CONFLICT DO NOTHING;
