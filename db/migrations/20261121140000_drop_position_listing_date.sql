-- Positions no longer record a listing date: the Romanson sync uses it only to work out the unlock date.
update public.positions set data = data - 'listingDate' where data ? 'listingDate';
