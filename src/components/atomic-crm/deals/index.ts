import React from "react";

const DealList = React.lazy(() => import("./DealList"));

export const DealListMobile = React.lazy(() => import("./DealListMobile"));

export default {
  list: DealList,
};
