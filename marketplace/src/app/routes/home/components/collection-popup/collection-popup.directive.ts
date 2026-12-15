import { Directive, input } from '@angular/core';

import { CollectionPopupService } from './collection-popup.service';

/** Opens the collection's pop-up while the pointer rests on this (a collection's name); it follows the pointer */
@Directive({
  selector: '[appCollectionPopup]',
  standalone: true,
  host: {
    '(mouseenter)': 'popupSvc.show(appCollectionPopup(), $event)',
    '(mousemove)': 'popupSvc.move($event)',
    '(mouseleave)': 'popupSvc.hide()',
    '(wheel)': 'popupSvc.hide()',
  },
})
export class CollectionPopupDirective {

  /** The collection's slug */
  appCollectionPopup = input.required<string>();

  constructor(protected popupSvc: CollectionPopupService) {}
}
