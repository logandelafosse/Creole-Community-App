-- 0168 more professions: twenty that the list of 0167 missed (Logan's yes, 2026-12-29).
--
-- The check is written again with the whole list. Every code of 0167 is still on it, so no
-- profile changes. PROFESSIONS in packages/actors/src/professions.ts repeats it.

alter table actors.member_profiles
  drop constraint member_profiles_professions_check,
  add constraint member_profiles_professions_check check (
    cardinality(professions) <= 3
    and professions <@ array[
      'accountant', 'actor', 'appliance_repair', 'architect', 'artist', 'banker', 'barber',
      'builder', 'business_owner', 'caregiver', 'carpenter', 'child_care', 'cleaner', 'clergy',
      'cook', 'counselor', 'craftsperson', 'dentist', 'designer', 'doctor', 'driver',
      'electrician', 'engineer', 'equipment_operator', 'event_planner', 'farmer',
      'financial_agent', 'first_responder', 'fisher', 'fitness_trainer', 'florist',
      'government_worker', 'handyman', 'historian', 'hospitality', 'human_resources', 'hvac',
      'interpreter', 'it_support', 'journalist', 'landscaper', 'language_teacher', 'lawyer',
      'librarian', 'locksmith', 'marketing', 'mason', 'massage_therapist', 'mechanic',
      'medical_technician', 'midwife', 'musician', 'notary', 'nurse', 'office_worker',
      'painter', 'pharmacist', 'photographer', 'plant_worker', 'plumber', 'project_manager',
      'radio_host', 'real_estate_agent', 'roofer', 'sales', 'scientist', 'software_developer',
      'sound_technician', 'tailor', 'teacher', 'therapist', 'tour_guide', 'veterinarian',
      'welder', 'writer'
    ]::text[]);
